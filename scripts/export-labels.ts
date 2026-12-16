// Exporterar konsensus-etiketter till data/labels/labels.jsonl (omkörbar). Bilder = bara URL, inga filer.
// Körs i en container med DB: npx tsx scripts/export-labels.ts > data/labels/labels.jsonl
import { writeFileSync } from "node:fs";
import { pool } from "../src/db/pool.ts";
const { rows } = await pool.query(`
  SELECT v.house, v.external_id, v.status, v.votes, v.created_at, i.title, left(i.description, 600) AS description,
         i.category, i.category_conf, i.cat_model,
         (SELECT m.url FROM media m WHERE m.house=i.house AND m.owner_type='item' AND m.owner_external_id=i.external_id
            AND m.kind='image' ORDER BY m.sort NULLS LAST LIMIT 1) AS image_url
    FROM category_votes v JOIN items i ON i.house=v.house AND i.external_id=v.external_id
   ORDER BY v.house, v.external_id`);
const lines: string[] = [];
for (const r of rows) {
  const v = r.votes as Record<string, { key?: string | null }>;
  const votes = Object.fromEntries(Object.entries(v).filter(([k]) => ["nemotron", "gemma4", "luna", "muse", "qwen4", "haiku", "nova", "glm", "sonnet"].includes(k)).map(([k, x]) => [k, x?.key ?? null]));
  lines.push(JSON.stringify({
    house: r.house, external_id: r.external_id, title: r.title, description: r.description, image_url: r.image_url,
    label: r.status === "approved" ? r.category : null,   // facit endast när godkänt
    status: r.status, label_source: r.status === "approved" ? r.cat_model : null, votes,
    previous_category: (v as { previous?: string }).previous ?? null,
  }));
}
// Skriv till fil (stdout-pipe + process.exit klippte utdatat). Sökväg: argv[2] eller /app/data/images/labels.jsonl
writeFileSync(process.argv[2] ?? "/app/data/images/labels.jsonl", lines.join("\n") + "\n");
console.log(`exporterade ${lines.length}`);
await pool.end(); process.exit(0);
