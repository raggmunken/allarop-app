// Läser /app/data/images/sonnet-out.json [{house,external_id,key}] och tillämpar: Sonnet-svar som matchar en nyckel med >=2 röster = godkänt (3 av 5).
import { readFileSync } from "node:fs";
import { pool } from "../src/db/pool.ts";
import { validKeys } from "../src/ai/classify-llm.ts";
const VALID = validKeys();
const res = JSON.parse(readFileSync("/app/data/images/sonnet-out.json", "utf8")) as { house: string; external_id: string; key: string | null }[];
let approved = 0, still = 0;
for (const r of res) {
  const k = r.key && VALID.has(r.key) ? r.key : null;
  const { rows } = await pool.query(`SELECT votes FROM category_votes WHERE house=$1 AND external_id=$2`, [r.house, r.external_id]);
  if (!rows[0]) continue;
  const v = rows[0].votes as Record<string, { key: string | null }>;
  const cnt = [v.nemotron?.key, v.gemma4?.key, v.luna?.key, v.qwen4?.key].filter((x) => x && x === k).length;
  const ok = !!k && cnt >= 2;
  await pool.query(`UPDATE category_votes SET votes = votes || $3::jsonb, status=$4 WHERE house=$1 AND external_id=$2`,
    [r.house, r.external_id, JSON.stringify({ sonnet: { key: k } }), ok ? "approved" : "disputed"]);
  if (ok) {
    await pool.query(`UPDATE items SET category=$1, category_conf='llm', category_conflict=false, cat_model='consensus5-sonnet' WHERE house=$2 AND external_id=$3 AND category_conf IS DISTINCT FROM 'human'`, [k, r.house, r.external_id]);
    approved++;
  } else still++;
}
console.log(`sonnet: ${approved} godkända, ${still} kvar att granska av människa`);
await pool.end(); process.exit(0);
