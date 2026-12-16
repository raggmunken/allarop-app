// Bygger prisstatistik ur sålda objekt (price_history x items.category) till price_stats / price_stats_12m / price_examples.
// Nattjobb (cron på modu). Dolda hus (tradera/auctionet/bukowskis m.fl.) ingår inte. Klubbslag (final_bid), exkl. avgifter.
import { pool } from "../src/db/pool.ts";
import { getHiddenHouses } from "../src/db/repo.ts";
const hidden = [...new Set([...(await getHiddenHouses().catch(() => [] as string[])), "tradera", "auctionet", "bukowskis"])];
const c = await pool.connect();
const t0 = Date.now();
try {
  await c.query(`SET statement_timeout = 0`);
  await c.query(`CREATE TABLE IF NOT EXISTS price_stats (key text NOT NULL, month date NOT NULL, n int NOT NULL, p10 bigint, p25 bigint, p50 bigint, p75 bigint, p90 bigint, PRIMARY KEY (key, month))`);
  await c.query(`CREATE TABLE IF NOT EXISTS price_stats_12m (key text PRIMARY KEY, n int NOT NULL, p10 bigint, p25 bigint, p50 bigint, p75 bigint, p90 bigint, n_prev int, p50_prev bigint, built_at timestamptz NOT NULL)`);
  await c.query(`CREATE TABLE IF NOT EXISTS price_examples (key text NOT NULL, rn int NOT NULL, title text, price bigint, house text, ended date, PRIMARY KEY (key, rn))`);
  await c.query("BEGIN");
  await c.query(`CREATE TEMP TABLE ps_base ON COMMIT DROP AS
    SELECT i.category AS cat, date_trunc('month', ph.ended_at)::date AS month, ph.final_bid AS p, ph.house, left(ph.item_title, 110) AS title, ph.ended_at AS ended
    FROM price_history ph JOIN items i ON i.house = ph.house AND i.external_id = ph.item_external_id
    WHERE ph.sold AND ph.final_bid > 0 AND ph.ended_at BETWEEN now() - interval '60 months' AND now()
      AND i.category IS NOT NULL AND i.category <> '' AND i.category NOT LIKE 'ovrigt%' AND COALESCE(i.currency, 'SEK') = 'SEK'
      AND ph.house <> ALL($1::text[])`, [hidden]);
  await c.query(`CREATE TEMP TABLE ps_keys ON COMMIT DROP AS
    SELECT cat AS key, month, p, ended, house, title FROM ps_base WHERE cat LIKE '%/%'
    UNION ALL SELECT split_part(cat, '/', 1), month, p, ended, house, title FROM ps_base
    UNION ALL SELECT '*', month, p, ended, house, title FROM ps_base`);
  const pc = (q: number, f = "") => `round(percentile_cont(${q}) WITHIN GROUP (ORDER BY p) ${f})::bigint`;
  await c.query(`DELETE FROM price_stats`);
  await c.query(`INSERT INTO price_stats SELECT key, month, count(*), ${pc(0.1)}, ${pc(0.25)}, ${pc(0.5)}, ${pc(0.75)}, ${pc(0.9)} FROM ps_keys GROUP BY key, month HAVING count(*) >= 5`);
  const cur = `FILTER (WHERE ended >= now() - interval '12 months')`, prev = `FILTER (WHERE ended < now() - interval '12 months' AND ended >= now() - interval '24 months')`;
  await c.query(`DELETE FROM price_stats_12m`);
  await c.query(`INSERT INTO price_stats_12m SELECT key, count(*) ${cur}, ${pc(0.1, cur)}, ${pc(0.25, cur)}, ${pc(0.5, cur)}, ${pc(0.75, cur)}, ${pc(0.9, cur)}, count(*) ${prev}, ${pc(0.5, prev)}, now()
    FROM ps_keys GROUP BY key HAVING count(*) ${cur} >= 30`);
  await c.query(`DELETE FROM price_examples`);
  await c.query(`INSERT INTO price_examples SELECT key, rn, title, p, house, ended::date FROM (
      SELECT key, title, p, house, ended, row_number() OVER (PARTITION BY key ORDER BY ended DESC) rn FROM ps_keys
      WHERE title IS NOT NULL AND key IN (SELECT key FROM price_stats_12m)) t WHERE rn <= 8`);
  await c.query("COMMIT");
  const r = await c.query(`SELECT (SELECT count(*) FROM price_stats_12m) AS keys, (SELECT n FROM price_stats_12m WHERE key='*') AS tot, (SELECT count(*) FROM price_stats) AS rows`);
  console.log(`price_stats klart på ${Math.round((Date.now() - t0) / 1000)} s:`, JSON.stringify(r.rows[0]));
} catch (e) { await c.query("ROLLBACK").catch(() => {}); console.error("FEL", e); process.exitCode = 1; }
finally { c.release(); await pool.end(); }
