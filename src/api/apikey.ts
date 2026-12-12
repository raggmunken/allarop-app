// API-nycklar för data-endpoints (sök, objekt, prisstatistik, MCP).
//
// Without a key anyone could scrape the whole catalogue + sold prices.
// The SPA is same-origin (API="") and needs no key of its own: HTML
// responses set an httpOnly `site` cookie, and the site key is only
// honored when the request also looks same-origin (matching Origin or
// Referer host) - which every real SPA XHR does. A scraper that just
// fetches the HTML, keeps the cookie, and calls the API directly (no
// Origin/Referer) gets 403.
//
// External clients (scrapers, MCP, other apps) pass their own key:
//   Authorization: Bearer <key>   |   X-API-Key: <key>   |   ?api_key=<key>
//
// Env:
//   API_KEY       - master key; accepted everywhere (and by the MCP)
//   API_KEY_SITE  - key for the site cookie (defaults to a value derived
//                   from ADMIN_SECRET so restarts don't invalidate cookies)
//   API_KEYS      - optional "name:value,name2:value2" extra keys. The MCP
//                   additionally accepts any key whose name starts with "mcp".

import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";

const safeEq = (a: string, b: string): boolean => {
  if (!a || !b || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
};

const masterKey = (): string => process.env.API_KEY ?? "";

/** Protection is opt-in: only enforced once API_KEY is configured. */
export const gateActive = (): boolean => masterKey().length > 0;

const siteKey = (): string => {
  const explicit = process.env.API_KEY_SITE ?? "";
  if (explicit) return explicit;
  // Deterministic from the admin secret so restarts don't invalidate cookies.
  const seed = process.env.ADMIN_SECRET ?? "allarop";
  return "site-" + createHash("sha256").update(`allrop-site:${seed}`).digest("hex").slice(0, 32);
};

const extraKeys = (): [string, string][] => {
  const out: [string, string][] = [];
  for (const part of (process.env.API_KEYS ?? "").split(",")) {
    const i = part.trim().indexOf(":");
    if (i > 0) out.push([part.trim().slice(0, i), part.trim().slice(i + 1)]);
  }
  return out;
};

export interface ApiKeyIdentity {
  kind: "master" | "site" | (string & {});
}

const COOKIE_NAME = "site";
const COOKIE_TTL_S = 60 * 60 * 24 * 90; // 90 dagar

function cookieValue(req: IncomingMessage): string | null {
  const h = req.headers.cookie;
  if (!h) return null;
  for (const part of h.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    if (part.slice(0, i).trim() === COOKIE_NAME) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** True if Origin/Referer (when present) points at this same host. */
function sameOriginContext(req: IncomingMessage, url: URL): boolean {
  const host = url.host;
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

/**
 * Identify the request by API key.
 * - Explicit keys (header/query) are always checked.
 * - The site cookie is only honored for the site/master key AND when the
 *   request carries a same-origin Origin/Referer (real SPA XHR).
 */
export function identifyApiKey(req: IncomingMessage, url: URL): ApiKeyIdentity | null {
  const candidates: string[] = [];
  const auth = req.headers.authorization;
  if (auth && auth.toLowerCase().startsWith("bearer ")) candidates.push(auth.slice(7).trim());
  const xk = req.headers["x-api-key"];
  if (typeof xk === "string" && xk.length > 0) candidates.push(xk);
  const q = url.searchParams.get("api_key");
  if (q) candidates.push(q);

  const master = masterKey();
  for (const c of candidates) {
    if (master && safeEq(c, master)) return { kind: "master" };
  }
  for (const [name, value] of extraKeys()) {
    for (const c of candidates) {
      if (safeEq(c, value)) return { kind: name };
    }
  }

  const ck = cookieValue(req);
  if (ck && sameOriginContext(req, url)) {
    const sk = siteKey();
    if (safeEq(ck, sk)) return { kind: "site" };
    if (master && safeEq(ck, master)) return { kind: "master" };
  }
  return null;
}

/**
 * Gate for data endpoints. Returns true if the request was rejected.
 * For MCP (opts.mcp) only master or "mcp"-named keys are accepted.
 */
export function requireApiKey(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  opts: { mcp?: boolean } = {},
): boolean {
  if (!gateActive()) return false; // ej konfigurerad → öppet
  const id = identifyApiKey(req, url);
  if (id) {
    if (opts.mcp && id.kind !== "master" && !id.kind.startsWith("mcp")) {
      return reject(res, true); // a site cookie must not open the MCP
    }
    return false;
  }
  return reject(res, opts.mcp === true);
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

/** Set-Cookie value so the browser auto-carries the site key on XHR. */
export function siteKeyCookieHeader(): string {
  return `${COOKIE_NAME}=${encodeURIComponent(siteKey())}; Path=/; Max-Age=${COOKIE_TTL_S}; HttpOnly; SameSite=Lax; Secure`;
}
