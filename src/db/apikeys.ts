/**
 * API-nycklar + tierar + usage (DB-baserat). Hanteras via /admin.
 *
 * - api_key_tiers: namngivna gränser (rate per fönster + dagligt tak + MCP).
 * - api_keys: en nyckel per rad; value lagras i klartext (publiceras vid create).
 * - api_usage: en rad per (nyckel, dag, endpoint) → statistik i /admin.
 *
 * Nyckelvalidering körs per request med en kort in-memory-cache (5 s) så att
 * vanliga requests inte slår mot DB:n, och en per-nominal rate-limiter (in-memory,
 * per process) som utför tierens fönstertak innan dagstalet räknas.
 */

import { randomUUID } from "node:crypto";
import { pool } from "./pool.ts";

export interface Tier {
  id: string;
  name: string;
  rateLimit: number;
  windowMs: number;
  dailyLimit: number | null;
  mcpAllowed: boolean;
  sortOrder: number;
}

export interface ApiKeyRow {
  id: number;
  name: string;
  value: string;
  tierId: string;
  mcpAllowed: boolean;
  active: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface KeyIdentity {
  kind: "master" | "site" | "key";
  keyId?: number;
  tier?: Tier;
  mcpAllowed: boolean;
}

const DEFAULT_TIER_ID = "default";

export const DEFAULT_TIERS: Tier[] = [
  { id: "free", name: "Free", rateLimit: 60, windowMs: 60_000, dailyLimit: 10_000, mcpAllowed: false, sortOrder: 0 },
  { id: "pro", name: "Pro", rateLimit: 300, windowMs: 60_000, dailyLimit: 200_000, mcpAllowed: true, sortOrder: 10 },
  { id: "partner", name: "Partner", rateLimit: 1000, windowMs: 60_000, dailyLimit: 1_000_000, mcpAllowed: true, sortOrder: 20 },
  { id: DEFAULT_TIER_ID, name: "Unlimited", rateLimit: 600, windowMs: 60_000, dailyLimit: null, mcpAllowed: true, sortOrder: 30 },
];

/** Seedar tier-tabellen (idempotent) och garanterar att en default-tier finns. */
export async function ensureTiers(): Promise<void> {
  for (const t of DEFAULT_TIERS) {
    await pool.query(
      `INSERT INTO api_key_tiers (id, name, rate_limit, window_ms, daily_limit, mcp_allowed, sort_order)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (id) DO NOTHING`,
      [t.id, t.name, t.rateLimit, t.windowMs, t.dailyLimit, t.mcpAllowed, t.sortOrder],
    );
  }
}

export async function listTiers(): Promise<Tier[]> {
  const { rows } = await pool.query<TierRow>(
    `SELECT id, name, rate_limit, window_ms, daily_limit, mcp_allowed, sort_order
     FROM api_key_tiers ORDER BY sort_order, id`,
  );
  return rows.map(rowToTier);
}

export async function upsertTier(t: Tier): Promise<void> {
  await pool.query(
    `INSERT INTO api_key_tiers (id, name, rate_limit, window_ms, daily_limit, mcp_allowed, sort_order)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (id) DO UPDATE SET
       name=EXCLUDED.name, rate_limit=EXCLUDED.rate_limit, window_ms=EXCLUDED.window_ms,
       daily_limit=EXCLUDED.daily_limit, mcp_allowed=EXCLUDED.mcp_allowed, sort_order=EXCLUDED.sort_order`,
    [t.id, t.name, t.rateLimit, t.windowMs, t.dailyLimit, t.mcpAllowed, t.sortOrder],
  );
}

export async function deleteTier(id: string): Promise<boolean> {
  if (id === DEFAULT_TIER_ID) throw new Error("default-tieren kan inte raderas");
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM api_keys WHERE tier_id=$1 AND active`, [id]);
  const n = rows[0]?.n ?? 0;
  if (n > 0) throw new Error(`tieren har ${n} aktiva nycklar - flytta dem först`);
  const r = await pool.query(`DELETE FROM api_key_tiers WHERE id=$1`, [id]);
  return (r.rowCount ?? 0) > 0;
}

interface TierRow {
  id: string; name: string; rate_limit: number; window_ms: number;
  daily_limit: number | null; mcp_allowed: boolean; sort_order: number;
}
const rowToTier = (r: TierRow): Tier => ({
  id: r.id, name: r.name, rateLimit: r.rate_limit, windowMs: r.window_ms,
  dailyLimit: r.daily_limit, mcpAllowed: r.mcp_allowed, sortOrder: r.sort_order,
});

// ---- Nycklar ----

const KEY_PREFIX = "allr_";

function genKeyValue(): string {
  // 32 random chars → ~190 bit entropy; prefix makes the origin obvious in logs.
  return KEY_PREFIX + randomUUID().replace(/-/g, "").slice(0, 32);
}

export async function createKey(
  name: string,
  tierId: string,
  mcpAllowed: boolean,
): Promise<{ key: ApiKeyRow; value: string }> {
  const tier = (await listTiers()).find((t) => t.id === tierId);
  if (!tier) throw new Error(`okänd tier: ${tierId}`);
  const value = genKeyValue();
  const { rows } = await pool.query<KeyRow>(
    `INSERT INTO api_keys (name, value, tier_id, mcp_allowed)
     VALUES ($1,$2,$3,$4) RETURNING *`,
    [name.trim() || "nyckel", value, tierId, mcpAllowed],
  );
  const row = rows[0];
  if (!row) throw new Error("createKey: ingen rad returnerad");
  return { key: rowToKey(row), value };
}

export async function listKeys(): Promise<ApiKeyRow[]> {
  const { rows } = await pool.query<KeyRow>(
    `SELECT * FROM api_keys ORDER BY created_at DESC`,
  );
  return rows.map(rowToKey);
}

export async function updateKey(
  id: number,
  patch: { name?: string; tierId?: string; mcpAllowed?: boolean; active?: boolean },
): Promise<void> {
  if (patch.tierId) {
    const tier = (await listTiers()).find((t) => t.id === patch.tierId);
    if (!tier) throw new Error(`okänd tier: ${patch.tierId}`);
  }
  const sets: string[] = [];
  const vals: unknown[] = [];
  const push = (col: string, v: unknown) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
  if (patch.name !== undefined) push("name", patch.name.trim() || "nyckel");
  if (patch.tierId) push("tier_id", patch.tierId);
  if (patch.mcpAllowed !== undefined) push("mcp_allowed", patch.mcpAllowed);
  if (patch.active !== undefined) push("active", patch.active);
  if (!sets.length) return;
  vals.push(id);
  await pool.query(`UPDATE api_keys SET ${sets.join(", ")} WHERE id=$${vals.length}`, vals);
}

export async function deleteKey(id: number): Promise<boolean> {
  const r = await pool.query(`DELETE FROM api_keys WHERE id=$1`, [id]);
  return (r.rowCount ?? 0) > 0;
}

interface KeyRow {
  id: number; name: string; value: string; tier_id: string;
  mcp_allowed: boolean; active: boolean; created_at: Date | string; last_used_at: Date | string | null;
}
interface JoinedKeyRow {
  id: number; name: string; value: string; tier_id: string;
  key_mcp: boolean; tier_name: string | null; rate_limit: number; window_ms: number;
  daily_limit: number | null; tier_mcp: boolean; sort_order: number | null;
}
const rowToKey = (r: KeyRow): ApiKeyRow => ({
  id: r.id, name: r.name, value: r.value, tierId: r.tier_id,
  mcpAllowed: r.mcp_allowed, active: r.active,
  createdAt: toIso(r.created_at), lastUsedAt: r.last_used_at ? toIso(r.last_used_at) : null,
});
const toIso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : String(v));

// ---- Validering per request (cache 5 s) ----

interface CachedKey {
  at: number;
  identity: KeyIdentity | null;
}
const keyCache = new Map<string, CachedKey>();
const CACHE_TTL_MS = 5_000;

const tierCache: { at: number; byId: Map<string, Tier> } = { at: 0, byId: new Map() };
async function tierById(): Promise<Map<string, Tier>> {
  if (Date.now() - tierCache.at > CACHE_TTL_MS) {
    const tiers = await listTiers();
    tierCache.byId = new Map(tiers.map((t) => [t.id, t]));
    tierCache.at = Date.now();
  }
  return tierCache.byId;
}
export function invalidateTierCache(): void {
  tierCache.at = 0;
  keyCache.clear();
}

/**
 * Identifierar en explicit API-nyckel (header/query). NULL = ingen nyckel given
 * eller ej känd. "site" cookie hanteras separat (se apikey.ts).
 */
export async function identifyKey(value: string): Promise<KeyIdentity | null> {
  if (!value) return null;
  const hit = keyCache.get(value);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.identity;
  let identity: KeyIdentity | null = null;
  try {
    const { rows } = await pool.query<JoinedKeyRow>(
      `SELECT k.id, k.name, k.value, k.tier_id, k.mcp_allowed AS key_mcp,
              t.name AS tier_name, t.rate_limit, t.window_ms, t.daily_limit,
              t.mcp_allowed AS tier_mcp, t.sort_order
       FROM api_keys k LEFT JOIN api_key_tiers t ON t.id = k.tier_id
       WHERE k.value = $1 AND k.active`,
      [value],
    );
    if (rows[0]) {
      const r = rows[0];
      const tier: Tier = {
        id: r.tier_id, name: r.tier_name ?? r.tier_id, rateLimit: r.rate_limit,
        windowMs: r.window_ms, dailyLimit: r.daily_limit,
        mcpAllowed: r.tier_mcp, sortOrder: r.sort_order ?? 0,
      };
      identity = {
        kind: "key", keyId: r.id, tier,
        mcpAllowed: r.key_mcp || tier.mcpAllowed,
      };
    }
  } catch {
    identity = null; // DB-fel → behandla som unknown (fail-closed for gated endpoints)
  }
  keyCache.set(value, { at: Date.now(), identity });
  return identity;
}

// ---- Per-nominal rate-limiter (tier fönstertak) + dagstal ----

interface Window { count: number; resetAt: number; day: string; dayCount: number }
const windows = new Map<string, Window>();
let lastSweep = Date.now();

function dayStr(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

/** true = tillåten. Kör INNAN dagstalet (billig in-memory-koll först). */
export function allowWindow(keyId: number, tier: Tier): boolean {
  const now = Date.now();
  if (now - lastSweep > 60_000) {
    lastSweep = now;
    for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
  }
  const k = String(keyId);
  let w = windows.get(k);
  if (!w || w.resetAt <= now) {
    w = { count: 0, resetAt: now + tier.windowMs, day: dayStr(), dayCount: 0 };
    windows.set(k, w);
  }
  if (w.day !== dayStr()) { w.day = dayStr(); w.dayCount = 0; } // ny dag → nollställ (ungefär)
  if (w.count >= tier.rateLimit) return false;
  w.count++;
  return true;
}

export function windowDayCount(keyId: number): number {
  return windows.get(String(keyId))?.dayCount ?? 0;
}

/** Dagligt totalantal (DB) för en nyckel. */
export async function dayTotal(keyId: number, day?: string): Promise<number> {
  const d = day ?? dayStr();
  const { rows } = await pool.query<{ n: string }>(
    `SELECT coalesce(sum(count),0)::text AS n FROM api_usage WHERE key_id=$1 AND day=$2`,
    [keyId, d],
  );
  return Number(rows[0]?.n ?? 0);
}

/**
 * Räkna en request. Kör efter att requestet slutfört (status kan vara 429).
 * Fire-and-forget: log-fel men never throw.
 */
export function recordUsage(
  keyId: number | null,
  endpoint: string,
  opts: { rejected?: boolean } = {},
): void {
  if (keyId == null) return;
  const day = dayStr();
  const ep = opts.rejected ? "rejected" : endpoint;
  void (async () => {
    try {
      await pool.query(
        `INSERT INTO api_usage (key_id, day, endpoint, count) VALUES ($1,$2,$3,1)
         ON CONFLICT (key_id, day, endpoint) DO UPDATE SET count = api_usage.count + 1`,
        [keyId, day, ep],
      );
      await pool.query(`UPDATE api_keys SET last_used_at = now() WHERE id=$1`, [keyId]);
      const w = windows.get(String(keyId));
      if (w) w.dayCount++;
    } catch (e) {
      console.error("api_usage loggning misslyckades", e);
    }
  })();
}

// ---- Statistik ----

export interface UsageStats {
  keys: Array<{
    id: number; name: string; tierId: string; active: boolean;
    lastUsedAt: string | null;
    today: number; week: number;
  }>;
  byEndpoint: Array<{ endpoint: string; count: number }>;
  byDay: Array<{ day: string; count: number }>;
  totals: { today: number; week: number; total: number };
}

export async function usageStats(days = 14): Promise<UsageStats> {
  const since = dayStr(new Date(Date.now() - (days - 1) * 86_400_000));
  const today = dayStr();
  const [keys, byEndpoint, byDay, totals] = await Promise.all([
    pool.query<{ id: number; name: string; tier_id: string; active: boolean; last_used_at: Date | string | null; today: string; week: string }>(
      `SELECT k.id, k.name, k.tier_id, k.active, k.last_used_at,
              coalesce((SELECT sum(u.count) FROM api_usage u WHERE u.key_id=k.id AND u.day=$1),0)::text AS today,
              coalesce((SELECT sum(u.count) FROM api_usage u WHERE u.key_id=k.id AND u.day>=$2),0)::text AS week
       FROM api_keys k ORDER BY k.created_at DESC`,
      [today, since],
    ),
    pool.query<{ endpoint: string; count: string }>(
      `SELECT endpoint, sum(count)::text AS count FROM api_usage WHERE day>=$1 GROUP BY endpoint ORDER BY count DESC LIMIT 20`,
      [since],
    ),
    pool.query<{ day: string; count: string }>(
      `SELECT day::text AS day, sum(count)::text AS count FROM api_usage WHERE day>=$1 GROUP BY day ORDER BY day`,
      [since],
    ),
    pool.query<{ today: string; week: string; total: string }>(
      `SELECT coalesce(sum(count) FILTER (WHERE day=$1),0)::text AS today,
              coalesce(sum(count) FILTER (WHERE day>=$2),0)::text AS week,
              coalesce(sum(count),0)::text AS total
       FROM api_usage`,
      [today, since],
    ),
  ]);
  return {
    keys: keys.rows.map((r) => ({
      id: r.id, name: r.name, tierId: r.tier_id, active: r.active,
      lastUsedAt: r.last_used_at ? toIso(r.last_used_at) : null,
      today: Number(r.today), week: Number(r.week),
    })),
    byEndpoint: byEndpoint.rows.map((r) => ({ endpoint: r.endpoint, count: Number(r.count) })),
    byDay: byDay.rows.map((r) => ({ day: r.day, count: Number(r.count) })),
    totals: { today: Number(totals.rows[0]?.today ?? 0), week: Number(totals.rows[0]?.week ?? 0), total: Number(totals.rows[0]?.total ?? 0) },
  };
}
