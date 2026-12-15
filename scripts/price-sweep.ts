/**
 * Prissvep (PS Auction): objekt utan bud saknar pris eftersom listkortet bara säger "Inga bud".
 * Hämtar live-data (/item/json: nästa lägsta bud + sluttid) för aktiva objekt UTAN current_bid OCH min_bid,
 * i omgångar, så att utropspris + avgifter (total_price via upsertItem) finns även före hot-pollen.
 * Rör inte galleri (media tom = rör ej) och finaliserar inte (avslutade lämnas åt hot-pollen).
 *   SWEEP_LIMIT=N (0 = alla)   SWEEP_BATCH=60   SWEEP_LOOP=1 (vila 10 min, om igen)
 */
import { PSAuctionConnector, HOUSE } from "../src/connectors/psauction/index.ts";
import { loadRawItems, upsertBids, upsertItem } from "../src/db/repo.ts";
import { feeModelFor } from "../src/fees/rules.ts";
import { pool } from "../src/db/pool.ts";

const BATCH = Number(process.env.SWEEP_BATCH ?? 60);
const LIMIT = Number(process.env.SWEEP_LIMIT ?? 0);
const LOOP = process.env.SWEEP_LOOP === "1";
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);

async function sweepOnce(): Promise<{ seen: number; priced: number; ended: number }> {
  const c = new PSAuctionConnector({ loadCache: () => loadRawItems(HOUSE, "item") });
  const tried = new Set<string>();
  let seen = 0, priced = 0, ended = 0;
  for (;;) {
    const { rows } = await pool.query<{ external_id: string }>(
      `SELECT external_id FROM items WHERE house=$1 AND status='active' AND current_bid IS NULL AND min_bid IS NULL
          AND ends_at > now() AND NOT (external_id = ANY($3::text[])) ORDER BY ends_at ASC LIMIT $2`,
      [HOUSE, BATCH, [...tried]]);
    if (rows.length === 0) break;
    const ids = rows.map((r) => r.external_id);
    ids.forEach((i) => tried.add(i));
    const map = await c.fetchItems(ids).catch((e) => { log(`fetchItems fel: ${String(e).slice(0, 120)}`); return new Map(); });
    for (const [id, r] of map) {
      seen++;
      if (r.item.status !== "active") { ended++; continue; }
      if (r.item.minBid == null && r.item.currentBid == null) continue;
      r.item.media = []; // tom = rör ej galleriet
      await upsertItem(r.item, feeModelFor(HOUSE));
      if (r.bids.length > 0) await upsertBids(id, HOUSE, r.bids);
      priced++;
    }
    log(`svep: ${JSON.stringify({ seen, priced, ended })}`);
    if (LIMIT > 0 && seen >= LIMIT) break;
  }
  return { seen, priced, ended };
}

for (;;) {
  const r = await sweepOnce();
  log(`KLART ${JSON.stringify(r)}`);
  if (!LOOP) break;
  await new Promise((s) => setTimeout(s, 600_000));
}
await pool.end();
process.exit(0);
