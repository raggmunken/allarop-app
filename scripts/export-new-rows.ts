// Löpande matning till eleven: konsensusrader skapade EFTER att träningsdatasetet frystes (cutoff) och ej tidigare exporterade.
// Skriver /app/data/images/new-delta/{rows.jsonl, train-img/*.jpg}; håller reda på exporterade i new-exported.json.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { pool } from "../src/db/pool.ts";
import { toVisionDataUrl } from "../src/ai/imageverify.ts";
const CUTOFF = process.env.STUDENT_CUTOFF ?? "2026-12-16T10:10:00Z";
const base = "/app/data/images"; const delta = `${base}/new-delta`;
rmSync(delta, { recursive: true, force: true }); mkdirSync(`${delta}/train-img`, { recursive: true });
const stateF = `${base}/new-exported.json`;
const done = new Set<string>(existsSync(stateF) ? (JSON.parse(readFileSync(stateF, "utf8")) as string[]) : []);
const { rows } = await pool.query(`SELECT v.house, v.external_id, v.status, v.created_at, i.title, left(i.description,300) AS description, i.category,
   (SELECT m.url FROM media m WHERE m.house=i.house AND m.owner_type='item' AND m.owner_external_id=i.external_id AND m.kind='image' ORDER BY m.sort NULLS LAST LIMIT 1) AS image
  FROM category_votes v JOIN items i ON i.house=v.house AND i.external_id=v.external_id WHERE v.created_at > $1 ORDER BY v.created_at DESC LIMIT 150`, [CUTOFF]);
const out: string[] = [];
for (const r of rows) {
  const key = `${r.house}/${r.external_id}`;
  if (done.has(key) || !r.image) continue;
  try {
    const u = await toVisionDataUrl(r.image);
    if (!u.startsWith("data:")) continue;
    const fn = `${r.house}__${r.external_id}`.replace(/[^A-Za-z0-9_.-]/g, "_");
    writeFileSync(`${delta}/train-img/${fn}.jpg`, Buffer.from(u.split(",")[1]!, "base64"));
    out.push(JSON.stringify({ house: r.house, external_id: r.external_id, title: r.title, description: r.description, label: r.status === "approved" ? r.category : null, status: r.status, created_at: new Date(r.created_at).toISOString(), trained: false }));
    done.add(key);
  } catch { /* hoppa */ }
}
writeFileSync(`${delta}/rows.jsonl`, out.join("\n") + (out.length ? "\n" : ""));
writeFileSync(stateF, JSON.stringify([...done]));
console.log(`nya: ${out.length} (totalt exporterade ${done.size})`);
await pool.end(); process.exit(0);
