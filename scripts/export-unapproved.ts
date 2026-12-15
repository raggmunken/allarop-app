// Exporterar objekt som INTE godkänts (category_votes status majority/disputed, ännu ej Sonnet-granskade) till /app/data/images/sonnet-in/
import { writeFileSync, mkdirSync } from "node:fs";
import { pool } from "../src/db/pool.ts";
import { buildImageClassifyPrompt } from "../src/ai/classify-llm.ts";
import { toVisionDataUrl } from "../src/ai/imageverify.ts";
import { houseCategoryKey } from "../src/categories/houseCategory.ts";
const dir = "/app/data/images/sonnet-in"; mkdirSync(dir, { recursive: true });
const { rows } = await pool.query(`SELECT v.house, v.external_id, v.votes, i.title, left(i.description,300) AS description, i.raw,
   (SELECT m.url FROM media m WHERE m.house=i.house AND m.owner_type='item' AND m.owner_external_id=i.external_id AND m.kind='image' ORDER BY m.sort NULLS LAST LIMIT 1) AS image
  FROM category_votes v JOIN items i ON i.house=v.house AND i.external_id=v.external_id
 WHERE v.status IN ('majority','disputed') AND NOT (v.votes ? 'sonnet') AND i.category_conf IS DISTINCT FROM 'human'`);
const out: unknown[] = [];
for (const r of rows) {
  if (!r.image) continue;
  const url = await toVisionDataUrl(r.image);
  if (!url.startsWith("data:")) continue;
  const id = `${r.house}__${r.external_id}`.replace(/[^A-Za-z0-9_.-]/g, "_");
  writeFileSync(`${dir}/${id}.jpg`, Buffer.from(url.split(",")[1]!, "base64"));
  const hk = houseCategoryKey(r.house, r.raw);
  const desc = (hk.raw && hk.key ? `[husets egen kategori: ${hk.raw}] ` : "") + (r.description ?? "");
  out.push({ id, house: r.house, external_id: r.external_id, prompt: buildImageClassifyPrompt([{ title: r.title, desc, house: r.house }]), votes: r.votes });
}
writeFileSync(`${dir}/index.json`, JSON.stringify(out));
console.log(`exporterade ${out.length} av ${rows.length}`);
await pool.end(); process.exit(0);
