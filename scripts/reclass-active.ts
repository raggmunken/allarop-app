// Gar igenom ALLA aktiva objekt ett i taget (bild+text, lokala Qwen4), jamfor med nuvarande
// kategori och rattar de som ligger fel. Gamla varden loggas (reclass-changes.jsonl) sa det gar att aterstalla.
// Resumable via settings.reclass_active_cursor; klart-flagga settings.reclass_active_done.
import { appendFileSync } from "node:fs";
import { pool } from "../src/db/pool.ts";
import { buildImageClassifyPrompt, parseClassifyResponse } from "../src/ai/classify-llm.ts";
import { callLocalLlm } from "../src/ai/llm-local.ts";
import { toVisionDataUrl } from "../src/ai/imageverify.ts";

const LOG = "/app/data/images/reclass-changes.jsonl";
const KEY_CUR = "reclass_active_cursor";
const KEY_DONE = "reclass_active_done";
const LIMIT = Number(process.env.RECLASS_LIMIT ?? 0); // 0 = ingen grans
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);

async function getSetting(k: string): Promise<string | null> {
  const r = await pool.query<{ value: string }>("SELECT value FROM settings WHERE key=$1", [k]);
  return r.rows[0]?.value ?? null;
}
async function setSetting(k: string, v: string): Promise<void> {
  await pool.query(
    "INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()", [k, v]);
}

async function main(): Promise<void> {
  if (await getSetting(KEY_DONE)) { log("redan klart"); process.exit(0); }
  const cur = (await getSetting(KEY_CUR)) ?? "|";
  let [lastHouse, lastId] = [cur.split("|")[0] ?? "", cur.split("|").slice(1).join("|")];
  let seen = 0, changed = 0, same = 0, skipped = 0, fails = 0;
  for (;;) {
    const { rows } = await pool.query(
      `SELECT i.house, i.external_id, i.title, left(i.description, 400) AS description, i.category, i.category_conf,
              (SELECT m.url FROM media m WHERE m.house=i.house AND m.owner_type='item'
                 AND m.owner_external_id=i.external_id AND m.kind='image' ORDER BY m.sort NULLS LAST LIMIT 1) AS image
       FROM items i
       WHERE i.status='active' AND i.title IS NOT NULL AND (i.house, i.external_id) > ($1, $2)
         AND i.house NOT IN (SELECT jsonb_array_elements_text(value::jsonb) FROM settings WHERE key='hidden_houses')
       ORDER BY i.house, i.external_id LIMIT 50`, [lastHouse, lastId]);
    if (rows.length === 0) break;
    for (const r of rows) {
      if (LIMIT > 0 && seen >= LIMIT) { await setSetting(KEY_CUR, `${lastHouse}|${lastId}`); log(`gransen ${LIMIT} natt: ${changed} andrade`); await pool.end(); process.exit(1); }
      lastHouse = r.house; lastId = r.external_id; seen++;
      if (r.category_conf === "human" || !r.image) { skipped++; continue; }
      const url = await toVisionDataUrl(r.image);
      if (!url.startsWith("data:")) { skipped++; continue; }
      const content = [
        { type: "text", text: buildImageClassifyPrompt([{ title: r.title, desc: r.description, house: r.house }]) },
        { type: "image_url", image_url: { url } },
      ];
      const text = await callLocalLlm(content);
      const v = text ? parseClassifyResponse(text, 1).get(0) : undefined;
      if (!v) { if (++fails >= 8) { log("8 miss i rad - avbryter (LLM nere?)"); process.exit(1); } continue; }
      fails = 0;
      if (v.key !== r.category) {
        changed++;
        appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), house: r.house, id: r.external_id, title: r.title.slice(0, 90), old: r.category, oldConf: r.category_conf, new: v.key }) + "\n");
      } else same++;
      await pool.query(
        `UPDATE items SET category=$1, category_conf='llm', category_conflict=false,
                lot_count=COALESCE($4, lot_count),
                attrs=CASE WHEN $5::jsonb IS NOT NULL THEN COALESCE(items.attrs,'{}'::jsonb) || $5::jsonb ELSE items.attrs END
         WHERE house=$2 AND external_id=$3 AND category_conf IS DISTINCT FROM 'human'`,
        [v.key, r.house, r.external_id, v.n, v.attrs ? JSON.stringify(v.attrs) : null]);
    }
    await setSetting(KEY_CUR, `${lastHouse}|${lastId}`);
    log(`reclass: ${seen} sedda, ${same} oforandrade, ${changed} andrade, ${skipped} hoppade over (${lastHouse})`);
  }
  await setSetting(KEY_DONE, new Date().toISOString());
  log(`KLART: ${seen} sedda, ${changed} andrade`);
  await pool.end();
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(2); });
