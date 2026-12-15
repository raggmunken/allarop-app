/**
 * Kaskad-klassning (owner 2026-12-15): steg 1 = NVIDIA:s GRATIS Nemotron-3.5-Super-VL (bild+text, ~0,5 s),
 * accepteras bara i "betrodda" huvudkategorier (mätt: stämmer med Qwen4 i fordon/smycken/konst/kläder/
 * elektronik/lantbruk) och när husets egen kategori (om den finns) inte säger emot. Allt annat → lokala
 * Qwen4 (bild+text). Aktiva objekt först, sedan utgångna. Nemotron skriver BARA kategori (inga attribut:
 * märken/modeller gissas lätt). Spårbarhet: items.cat_model.
 *
 *   CASCADE_DRY=1       skriv inget, logga bara beslut   CASCADE_LIMIT=N  stanna efter N objekt
 *   CASCADE_WORKERS=3   parallella Nemotron-anrop         NVIDIA_API_KEY   krävs
 */
import { pool } from "../src/db/pool.ts";
import { buildImageClassifyPrompt, parseClassifyResponse, classifyVisionBatch, VisionRow } from "../src/ai/classify-llm.ts";
import { toVisionDataUrl } from "../src/ai/imageverify.ts";
import { houseCategoryKey } from "../src/categories/houseCategory.ts";
import { lexicon } from "../src/categories/learned.ts";

const MODEL = process.env.CASCADE_MODEL ?? "nvidia/nemotron-3.5-super-vl-120b-a12b";
const TRUSTED = new Set((process.env.CASCADE_TRUSTED ?? "fordon,smycken,konst,klader,elektronik,lantbruk").split(","));
const DRY = process.env.CASCADE_DRY === "1";
const LIMIT = Number(process.env.CASCADE_LIMIT ?? 0);
const WORKERS = Number(process.env.CASCADE_WORKERS ?? 3);
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);

interface Row extends VisionRow { raw: Record<string, unknown> | null; category: string | null; status: string }
const stats = { seen: 0, nemoOk: 0, escalated: 0, qwen4: 0, nemoFail: 0 };
const qwenQueue: Row[] = [];

async function nemotron(row: Row, dataUrl: string): Promise<{ key: string; n: number | null } | null> {
  const hk = houseCategoryKey(row.house, row.raw);
  const desc = (hk.raw && hk.key ? `[husets egen kategori: ${hk.raw}] ` : "") + (row.description ?? "");
  const content = [
    { type: "text", text: buildImageClassifyPrompt([{ title: row.title, desc, house: row.house }]) },
    { type: "image_url", image_url: { url: dataUrl } },
  ];
  for (let a = 0; a < 4; a++) {
    try {
      const r = await fetch("https://integrate.api.nvidia.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.NVIDIA_API_KEY}` },
        body: JSON.stringify({ model: MODEL, messages: [{ role: "user", content }], max_tokens: 400, temperature: 0, chat_template_kwargs: { enable_thinking: false } }),
        signal: AbortSignal.timeout(60_000),
      });
      if (r.status === 429) { await new Promise((s) => setTimeout(s, 3000 * (a + 1))); continue; }
      if (!r.ok) return null;
      const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
      const v = parseClassifyResponse(j.choices?.[0]?.message?.content ?? "", 1).get(0);
      if (!v) return null;
      // Husets egen kategori säger emot i huvudkategori → eskalera.
      if (hk.key && hk.key.split("/")[0] !== v.key.split("/")[0]) return null;
      return { key: v.key, n: v.n };
    } catch { /* retry */ }
  }
  return null;
}

async function ensureSchema(): Promise<void> {
  // cat_model-kolumnen läggs till manuellt (ALTER på items tar ACCESS EXCLUSIVE-lås; får aldrig köa bakom långa frågor)
  await pool.query(`SELECT cat_model FROM items LIMIT 0`);
}

const attempted = new Set<string>();
async function candidates(n: number, mode: "active" | "ended"): Promise<Row[]> {
  const order = mode === "active"
    ? "i.category_conflict DESC, cat_conf_rank(i.category_conf) ASC, i.ends_at ASC NULLS LAST"
    : "i.ends_at DESC NULLS LAST";
  const { rows } = await pool.query(
    `SELECT i.house, i.external_id, i.title, left(i.description, 300) AS description, i.raw, i.category, i.status,
            (SELECT m.url FROM media m WHERE m.house=i.house AND m.owner_type='item' AND m.owner_external_id=i.external_id
               AND m.kind='image' ORDER BY m.sort NULLS LAST LIMIT 1) AS image
       FROM items i
      WHERE i.title IS NOT NULL AND (i.category_conf IS NULL OR i.category_conf NOT IN ('llm','human'))
        AND (($2 = 'active' AND i.status = 'active') OR ($2 = 'ended' AND i.status <> 'active'))
        AND i.house NOT IN (SELECT jsonb_array_elements_text(value::jsonb) FROM settings WHERE key='hidden_houses')
        AND NOT (i.house || '/' || i.external_id = ANY($3::text[]))
      ORDER BY ${order}
      LIMIT $1`, [n, mode, [...attempted]]);
  for (const r of rows) attempted.add(`${r.house}/${r.external_id}`);
  return rows as Row[];
}

async function writeNemo(row: Row, key: string, n: number | null): Promise<void> {
  if (DRY) { log(`DRY ${row.house}/${row.external_id} ${row.category} → ${key}`); return; }
  await pool.query(
    `UPDATE items SET category=$1, category_conf='llm', category_conflict=false, cat_model='nemotron-3.5-super-vl',
            lot_count=COALESCE($4, lot_count), cat_verified_at=NULL
      WHERE house=$2 AND external_id=$3 AND category_conf IS DISTINCT FROM 'human'`, [key, row.house, row.external_id, n]);
}

async function nemoWorker(rows: Row[], idx: { i: number }): Promise<void> {
  for (;;) {
    const row = rows[idx.i++]; if (!row) return;
    stats.seen++;
    if (!row.image) { qwenQueue.push(row); stats.escalated++; continue; }
    const url = await toVisionDataUrl(row.image);
    const v = url.startsWith("data:") ? await nemotron(row, url) : null;
    if (v && TRUSTED.has(v.key.split("/")[0]!)) { await writeNemo(row, v.key, v.n); stats.nemoOk++; }
    else { if (!v) stats.nemoFail++; stats.escalated++; qwenQueue.push(row); }
  }
}

async function qwenDrain(): Promise<void> {
  while (qwenQueue.length > 0) {
    const row = qwenQueue.shift()!;
    if (DRY) { stats.qwen4++; continue; }
    await classifyVisionBatch([row]).catch(() => null);
    await pool.query(`UPDATE items SET cat_model='qwen4' WHERE house=$1 AND external_id=$2 AND category_conf='llm'`, [row.house, row.external_id]);
    stats.qwen4++;
  }
}

async function main(): Promise<void> {
  if (!process.env.NVIDIA_API_KEY) { console.error("NVIDIA_API_KEY saknas"); process.exit(1); }
  await ensureSchema(); await lexicon.ensureLoaded();
  let processed = 0;
  for (const mode of (process.env.CASCADE_MODES ?? "active,ended").split(",") as ("active" | "ended")[]) {
    log(`läge: ${mode}`);
    for (;;) {
      const rows = await candidates(40, mode);
      if (rows.length === 0) break;
      const idx = { i: 0 };
      await Promise.all([...Array.from({ length: WORKERS }, () => nemoWorker(rows, idx)), (async () => { for (let k = 0; k < 40 && (idx.i < rows.length || qwenQueue.length); k++) { await qwenDrain(); await new Promise((s) => setTimeout(s, 500)); } })()]);
      await qwenDrain();
      processed += rows.length;
      log(`kaskad[${mode}]: ${stats.seen} sedda | Nemotron klart ${stats.nemoOk} | eskalerade ${stats.escalated} (Nemotron-miss ${stats.nemoFail}) | Qwen4 ${stats.qwen4}`);
      if (LIMIT > 0 && processed >= LIMIT) break;
    }
    if (LIMIT > 0 && processed >= LIMIT) break;
  }
  log(`KLART: ${JSON.stringify(stats)}`);
  await pool.end();
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(2); });
