// API-nyckelgate för data-endpoints + MCP.
//
// Skyddar katalogen + sålda priser mot obehindrad scraping. Tre nyckelkällor:
//   1. site-cookie  - SPA:n (samma origin) får en httpOnly `site`-cookie på
//      HTML-svar; godkänns bara om Origin/Referer pekar på samma host (riktiga
//      SPA-XHR). Scraper som hämtar HTML + cookie men ringer API:t utan
//      Origin/Referer får 403.
//   2. env master   - API_KEY (env) accepteras överallt (och på MCP).
//   3. DB-nycklar   - skapade i /admin (api_keys), med tier-gränser (fönster +
//      dagligt tak) som utförs här och loggas till api_usage.
//
// Externa klienter skickar:  Authorization: Bearer <key> | X-API-Key: <key> | ?api_key=<key>
//
// Gaten är opt-in: utan API_KEY i env och utan aktiva DB-nycklar är allt öppet.

import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  identifyKey, allowWindow, dayTotal, recordUsage,
  type Tier,
} from "../db/apikeys.ts";
import { pool } from "../db/pool.ts";

const safeEq = (a: string, b: string): boolean => {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
};

const masterKey = (): string => process.env.API_KEY ?? "";

/**
 * Protection is opt-in: enforced once API_KEY (env) is set OR at least one
 * active DB key exists. (DB-count cached ~30 s so requests don't hit the DB.)
 */
let dbKeysCache: { at: number; n: number } = { at: 0, n: 0 };
export async function gateActive(): Promise<boolean> {
  if (masterKey()) return true;
  const now = Date.now();
  if (now - dbKeysCache.at > 30_000) {
    try {
      const { rows } = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM api_keys WHERE active`,
      );
      dbKeysCache = { at: now, n: rows[0]?.n ?? 0 };
    } catch {
      dbKeysCache = { at: now, n: dbKeysCache.n };
    }
  }
  return dbKeysCache.n > 0;
}

const siteKey = (): string => {
  const explicit = process.env.API_KEY_SITE ?? "";
  if (explicit) return explicit;
  // Deterministic from the admin secret so restarts don't invalidate cookies.
  const seed = process.env.ADMIN_SECRET ?? "allarop";
  return "site-" + createHash("sha256").update(`allrop-site:${seed}`).digest("hex").slice(0, 32);
};

export interface Identity {
  kind: "master" | "site" | "key";
  keyId?: number;
  tier?: Tier;
  mcpAllowed: boolean;
}

const COOKIE_NAME = "site";
const COOKIE_TTL_S = 60 * 60 * 24 * 90; // 90 dagar

function cookieValue(req: IncomingMessage): string | null {
  const h = req.headers.cookie;
  if (!h) return null;
  for (const part of String(h).split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    if (part.slice(0, i).trim() === COOKIE_NAME) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** True if Origin/Referer (when present) points at this same host. */
function sameOriginContext(req: IncomingMessage, url: URL): boolean {
  // Host-headern från anropet (url byggs med bas http://localhost, så url.host är fel bakom proxy).
  const host = String(req.headers.host ?? url.host);
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin.length > 0) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  const referer = req.headers.referer;
  if (typeof referer === "string" && referer.length > 0) {
    try {
      return new URL(referer).host === host;
    } catch {
      return false;
    }
  }
  return false; // neither header: not an in-page SPA request
}

function explicitKey(req: IncomingMessage, url: URL): string {
  const auth = req.headers.authorization;
  if (auth && auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  const xk = req.headers["x-api-key"];
  if (typeof xk === "string" && xk.length > 0) return xk;
  return url.searchParams.get("api_key") ?? "";
}

/**
 * Identify the request. NULL = no valid key.
 * Explicit keys (header/query): env-master, then DB keys (tier info attached).
 * The site cookie is only honored for the site/master key AND when the request
 * carries a same-origin Origin/Referer (real SPA XHR).
 */
export async function identifyApiKey(req: IncomingMessage, url: URL): Promise<Identity | null> {
  const explicit = explicitKey(req, url);
  const master = masterKey();
  if (explicit && master && safeEq(explicit, master)) return { kind: "master", mcpAllowed: true };

  const dbId = await identifyKey(explicit);
  if (dbId) return dbId as Identity;

  const ck = cookieValue(req);
  if (ck && sameOriginContext(req, url)) {
    const sk = siteKey();
    if (safeEq(ck, sk)) return { kind: "site", mcpAllowed: false };
    if (master && safeEq(ck, master)) return { kind: "master", mcpAllowed: true };
  }
  return null;
}

function reject(res: ServerResponse, mcp: boolean): boolean {
  res.statusCode = mcp ? 401 : 403;
  if (mcp) res.setHeader("WWW-Authenticate", 'Bearer realm="allarop-mcp"');
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(
    JSON.stringify({
      error: "api_key_required",
      message: mcp
        ? "Allarop MCP requires an API key. Configure it in your MCP client (Authorization: Bearer <key>) or append ?api_key=<key>."
        : "This Allarop data endpoint requires an API key. Send Authorization: Bearer <key>, X-API-Key: <key>, or ?api_key=<key>.",
      docs: "https://allarop.se/api",
    }),
  );
  return true;
}

function limitExceeded(
  res: ServerResponse,
  mcp: boolean,
  code: "rate_limited" | "daily_limit_exceeded",
  message: string,
  retryAfterS: number,
): boolean {
  res.statusCode = 429;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("retry-after", String(retryAfterS));
  res.end(JSON.stringify({ error: code, message, docs: "https://allarop.se/api" }));
  return true;
}

/**
 * Gate for data endpoints + MCP. Returns true if the request was rejected.
 * For DB keys also enforces the tier window + daily limits and records usage
 * (accepted and rejected). For MCP only master / mcp-allowed keys are accepted.
 */
export async function requireApiKey(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  opts: { mcp?: boolean } = {},
): Promise<boolean> {
  if (!(await gateActive())) return false; // ej konfigurerad → öppet

  const id = await identifyApiKey(req, url);
  if (!id) return reject(res, opts.mcp === true);

  if (opts.mcp && !id.mcpAllowed) return reject(res, true);

  if (id.kind === "key" && id.tier && id.keyId != null) {
    const tier = id.tier;
    if (!allowWindow(id.keyId, tier)) {
      recordUsage(id.keyId, url.pathname, { rejected: true });
      return limitExceeded(res, opts.mcp === true, "rate_limited",
        `För många anrop: max ${tier.rateLimit} per ${Math.round(tier.windowMs / 1000)} s.`,
        Math.ceil(tier.windowMs / 1000));
    }
    if (tier.dailyLimit != null) {
      const used = await dayTotal(id.keyId);
      if (used >= tier.dailyLimit) {
        recordUsage(id.keyId, url.pathname, { rejected: true });
        return limitExceeded(res, opts.mcp === true, "daily_limit_exceeded",
          `Dagligt tak nått (${tier.dailyLimit} requests/dag). Försök igen imorgon.`, 86_400);
      }
    }
    recordUsage(id.keyId, url.pathname);
  }
  return false;
}

/** Set-Cookie value so the browser auto-carries the site key on XHR. */
export function siteKeyCookieHeader(): string {
  return `${COOKIE_NAME}=${encodeURIComponent(siteKey())}; Path=/; Max-Age=${COOKIE_TTL_S}; HttpOnly; SameSite=Lax; Secure`;
}
