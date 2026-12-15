/**
 * Konsensus-klassning (owner 2026-12-15): samma objekt (bild + text + husets egen kategori) bedöms av TRE
 * oberoende modeller från olika tillverkare: Nemotron (NVIDIA, gratis), Gemma 4 (Google, OpenRouter, betalt,
 * data_collection=deny) och Qwen4 (Alibaba, lokalt). ENHÄLLIGT svar = godkänt (kategori skrivs, conf 'llm',
 * cat_model='consensus3'; antal/attribut tas från Qwen4). Annars RÖRS KATEGORIN INTE: rösterna sparas i
 * category_votes (status 'majority' | 'disputed') för granskning (människa / rapportknappen).
 *
 *   CONS_LIMIT=N  stanna efter N objekt     CONS_DRY=1  skriv inget (röster loggas ändå i tabellen? nej: ingenting)
 *   CONS_WORKERS=2  parallella objekt        CONS_GEMMA_MODEL (default google/gemma-4-26b-a4b-it)
 */
import { pool } from "../src/db/pool.ts";
import { buildImageClassifyPrompt, parseClassifyResponse, validKeys } from "../src/ai/classify-llm.ts";
import { callLocalLlm } from "../src/ai/llm-local.ts";
import { toVisionDataUrl } from "../src/ai/imageverify.ts";
import { houseCategoryKey } from "../src/categories/houseCategory.ts";

const NEMO = process.env.CONS_NEMO_MODEL ?? "nvidia/nemotron-3.5-super-vl-120b-a12b";
const GEMMA = process.env.CONS_GEMMA_MODEL ?? "google/gemma-4-26b-a4b-it";
const LIMIT = Number(process.env.CONS_LIMIT ?? 0);
const DRY = process.env.CONS_DRY === "1";
const WORKERS = Number(process.env.CONS_WORKERS ?? 2);
const VALID = validKeys();
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);
const stats = { seen: 0, unanimous: 0, majority: 0, disputed: 0, missing: 0, costUsd: 0 };

interface Row { house: string; external_id: string; title: string; description: string | null; raw: Record<string, unknown> | null; category: string | null; image: string | null }
interface Vote { key: string | null; n: number | null; attrs: unknown }

function pick(text: string): Vote {
  const v = parseClassifyResponse(text, 1).get(0);
  if (v) return { key: v.key, n: v.n, attrs: v.attrs };
  const m = text.match(/"k"\s*:\s*"([a-z]+\/[a-z0-9-]+)/);
  return { key: m && VALID.has(m[1]!) ? m[1]! : null, n: null, attrs: null };
}

async function chat(url: string, headers: Record<string, string>, body: object): Promise<{ text: string; cost: number } | null> {
  for (let a = 0; a < 4; a++) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(90_000) });
      if (r.status === 429) { await new Promise((s) => setTimeout(s, 3000 * (a + 1))); continue; }
      if (!r.ok) return null;
      const j = (await r.json()) as { choices?: { message?: { content?: string } }[]; usage?: { cost?: number } };
      return { text: j.choices?.[0]?.message?.content ?? "", cost: j.usage?.cost ?? 0 };
    } catch { /* retry */ }
  }
  return null;
}

async function ensureTable(): Promise<void> {
  await pool.query(`CREATE TABLE IF NOT EXISTS category_votes (
    house TEXT NOT NULL, external_id TEXT NOT NULL, votes JSONB NOT NULL, status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (house, external_id))`);
}

async function one(row: Row): Promise<void> {
  stats.seen++;
  if (!row.image) { stats.missing++; return; }
  const url = await toVisionDataUrl(row.image);
  if (!url.startsWith("data:")) { stats.missing++; return; }
  const hk = houseCategoryKey(row.house, row.raw);
  const desc = (hk.raw && hk.key ? `[husets egen kategori: ${hk.raw}] ` : "") + (row.description ?? "");
  const content = [
    { type: "text", text: buildImageClassifyPrompt([{ title: row.title, desc, house: row.house }]) },
    { type: "image_url", image_url: { url } },
  ];
  const messages = [{ role: "user", content }];
  const [nemo, gemma, qwen] = await Promise.all([
    chat("https://integrate.api.nvidia.com/v1/chat/completions", { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}` },
      { model: NEMO, messages, max_tokens: 400, temperature: 0, chat_template_kwargs: { enable_thinking: false } }),
    chat("https://openrouter.ai/api/v1/chat/completions", { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
      { model: GEMMA, messages, max_tokens: 400, temperature: 0, provider: { data_collection: "deny" }, reasoning: { enabled: false } }),
    callLocalLlm(content).then((t) => (t ? { text: t, cost: 0 } : null)),
  ]);
  stats.costUsd += gemma?.cost ?? 0;
  const votes = { nemotron: nemo ? pick(nemo.text) : { key: null, n: null, attrs: null }, gemma4: gemma ? pick(gemma.text) : { key: null, n: null, attrs: null }, qwen4: qwen ? pick(qwen.text) : { key: null, n: null, attrs: null } };
  const keys = [votes.nemotron.key, votes.gemma4.key, votes.qwen4.key];
  const valid = keys.filter((k): k is string => !!k);
  const top = valid.length ? [...new Set(valid)].map((k) => [k, valid.filter((x) => x === k).length] as const).sort((a, b) => b[1] - a[1])[0]! : null;
  const status = top && top[1] === 3 ? "unanimous" : top && top[1] === 2 ? "majority" : "disputed";
  stats[status]++;
  if (DRY) { log(`DRY ${status} ${row.house}/${row.external_id} ${JSON.stringify(keys)}`); return; }
  if (status === "unanimous") {
    const q = votes.qwen4;
    await pool.query(
      `UPDATE items SET category=$1, category_conf='llm', category_conflict=false, cat_model='consensus3',
              lot_count=COALESCE($4, lot_count),
              attrs=CASE WHEN $5::jsonb IS NOT NULL THEN COALESCE(items.attrs,'{}'::jsonb) || $5::jsonb ELSE items.attrs END
        WHERE house=$2 AND external_id=$3 AND category_conf IS DISTINCT FROM 'human'`,
      [top![0], row.house, row.external_id, q.n, q.attrs ? JSON.stringify(q.attrs) : null]);
  } else {
    await pool.query(
      `INSERT INTO category_votes (house, external_id, votes, status) VALUES ($1,$2,$3::jsonb,$4)
       ON CONFLICT (house, external_id) DO UPDATE SET votes=EXCLUDED.votes, status=EXCLUDED.status, created_at=now()`,
      [row.house, row.external_id, JSON.stringify({ ...votes, current: row.category }), status]);
  }
}

const attempted = new Set<string>();
async function candidates(n: number): Promise<Row[]> {
  const { rows } = await pool.query(
    `SELECT i.house, i.external_id, i.title, left(i.description, 300) AS description, i.raw, i.category,
            (SELECT m.url FROM media m WHERE m.house=i.house AND m.owner_type='item' AND m.owner_external_id=i.external_id
               AND m.kind='image' ORDER BY m.sort NULLS LAST LIMIT 1) AS image
       FROM items i
      WHERE i.status = 'active' AND i.title IS NOT NULL AND (i.category_conf IS NULL OR i.category_conf NOT IN ('llm','human'))
        AND i.house NOT IN (SELECT jsonb_array_elements_text(value::jsonb) FROM settings WHERE key='hidden_houses')
        AND NOT (i.house || '/' || i.external_id = ANY($2::text[]))
        AND NOT EXISTS (SELECT 1 FROM category_votes v WHERE v.house=i.house AND v.external_id=i.external_id)
      ORDER BY i.category_conflict DESC, cat_conf_rank(i.category_conf) ASC, i.ends_at ASC NULLS LAST
      LIMIT $1`, [n, [...attempted]]);
  for (const r of rows) attempted.add(`${r.house}/${r.external_id}`);
  return rows as Row[];
}

async function main(): Promise<void> {
  for (const k of ["NVIDIA_API_KEY", "OPENROUTER_API_KEY"]) if (!process.env[k]) { console.error(`${k} saknas`); process.exit(1); }
  await ensureTable();
  let done = 0;
  for (;;) {
    const rows = await candidates(Math.min(20, LIMIT > 0 ? LIMIT - done : 20));
    if (rows.length === 0) break;
    const idx = { i: 0 };
    await Promise.all(Array.from({ length: WORKERS }, async () => { for (;;) { const r = rows[idx.i++]; if (!r) return; await one(r).catch((e) => log(`fel: ${String(e).slice(0, 100)}`)); } }));
    done += rows.length;
    log(`konsensus: ${JSON.stringify(stats)}`);
    if (LIMIT > 0 && done >= LIMIT) break;
  }
  log(`KLART: ${JSON.stringify(stats)}`);
  await pool.end();
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(2); });
