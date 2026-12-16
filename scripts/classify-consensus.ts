/**
 * Konsensus-klassning (owner 2026-12-15): samma objekt (bild + text + husets egen kategori) skickas SAMTIDIGT till
 * FYRA oberoende modeller från olika tillverkare: Nemotron (NVIDIA, gratis), Gemma 4 (Google) och gpt-6-luna (OpenAI)
 * via OpenRouter (betalt, data_collection=deny) samt Qwen4 (Alibaba, lokalt). >=3 AV 4 med samma nyckel = godkänt
 * (kategori skrivs, conf 'llm', cat_model='consensus4'; antal/attribut från Qwen4 om Qwen4 är bland de samstämmiga,
 * annars bara kategori). Annars RÖRS KATEGORIN INTE: rösterna sparas i category_votes ('majority' = 2 röster, 'disputed')
 * för granskning. Godkända sparas också i category_votes (status 'approved') med gammal kategori (spårbarhet).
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
const GEMMA_FREE = process.env.CONS_GEMMA_FREE_MODEL ?? "google/gemma-4-26b-a4b-it:free";
const LUNA = process.env.CONS_LUNA_MODEL ?? "openai/gpt-6-luna";
const MUSE = process.env.CONS_MUSE_MODEL ?? "meta/muse-ember-1.1:free";
const NOVA = process.env.CONS_NOVA_MODEL ?? "amazon/nova-2-lite-v1";
const GLM = process.env.CONS_GLM_MODEL ?? "z-ai/glm-5.3-flash";
const HAIKU = process.env.CONS_HAIKU_MODEL ?? "anthropic/claude-haiku-5.5";
const LIMIT = Number(process.env.CONS_LIMIT ?? 0);
const DRY = process.env.CONS_DRY === "1";
const WORKERS = Number(process.env.CONS_WORKERS ?? 2);
const VALID = validKeys();
const log = (m: string) => console.log(`[${new Date().toISOString()}] ${m}`);
const MAX_USD = Number(process.env.CONS_MAX_USD ?? 3); // hård spärr: OpenRouter-saldot är litet
const stats = { seen: 0, approved: 0, majority: 0, disputed: 0, missing: 0, skipped: 0, freeOnly: 0, haiku: 0, extra: 0, costUsd: 0 };
let consecutiveFail = 0;

interface Row { house: string; external_id: string; title: string; description: string | null; raw: Record<string, unknown> | null; category: string | null; image: string | null }
interface Vote { key: string | null; n: number | null; attrs: unknown }

function pick(text: string): Vote {
  const v = parseClassifyResponse(text, 1).get(0);
  if (v) return { key: v.key, n: v.n, attrs: v.attrs };
  const m = text.match(/"k"\s*:\s*"([a-z]+\/[a-z0-9-]+)/);
  return { key: m && VALID.has(m[1]!) ? m[1]! : null, n: null, attrs: null };
}

async function chat(url: string, headers: Record<string, string>, body: object, timeoutMs = 60_000, tries = 3): Promise<{ text: string; cost: number } | null> {
  for (let a = 0; a < tries; a++) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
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
  const t0 = Date.now();
  const url = await toVisionDataUrl(row.image);
  if (process.env.CONS_DEBUG) log(`bild ${row.house}/${row.external_id} ${Date.now() - t0} ms`);
  if (!url.startsWith("data:")) { stats.missing++; return; }
  const hk = houseCategoryKey(row.house, row.raw);
  const desc = (hk.raw && hk.key ? `[husets egen kategori: ${hk.raw}] ` : "") + (row.description ?? "");
  const content = [
    { type: "text", text: buildImageClassifyPrompt([{ title: row.title, desc, house: row.house }]) },
    { type: "image_url", image_url: { url } },
  ];
  const messages = [{ role: "user", content }];
  const orHeaders = { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` };
  const orBody = (model: string) => ({ model, messages, max_tokens: 400, temperature: 0, provider: { data_collection: "deny" }, reasoning: { enabled: false } });
  // Prioritet (owner 2026-12-15): 1) GRATIS (Muse/Meta, Gemma/Google :free, Nemotron/NVIDIA), 2) betald OpenRouter (gpt-6-luna,
  // Gemma betald om gratisvarianten uteblev) + lokala Qwen4, 3) Claude (Haiku 5.5) som sista domare. Ett lag per tillverkare.
  const none = { key: null, n: null, attrs: null } as Vote;
  const votes: Record<string, Vote> = { nemotron: none, gemma4: none, muse: none, luna: none, qwen4: none, haiku: none, nova: none, glm: none };
  const OR = "https://openrouter.ai/api/v1/chat/completions";
  const orMuse = { model: MUSE, messages, max_tokens: 3000, temperature: 0, provider: { data_collection: "deny" }, reasoning: { enabled: true, effort: "low" } };
  const [nemo, gemmaF, muse] = await Promise.all([
    chat("https://integrate.api.nvidia.com/v1/chat/completions", { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}` },
      { model: NEMO, messages, max_tokens: 400, temperature: 0, chat_template_kwargs: { enable_thinking: false } }, 8_000, 1),
    chat(OR, orHeaders, orBody(GEMMA_FREE), 30_000, 2),
    chat(OR, orHeaders, orMuse, 60_000, 2),
  ]);
  if (nemo) votes.nemotron = pick(nemo.text);
  if (gemmaF) votes.gemma4 = pick(gemmaF.text);
  if (muse) votes.muse = pick(muse.text);
  if (process.env.CONS_DEBUG) log(`gratis klara ${Date.now() - t0} ms nemo=${!!nemo} gemmaF=${!!gemmaF} muse=${!!muse}`);
  const tally = () => {
    const valid = Object.values(votes).map((v) => v.key).filter((k): k is string => !!k);
    const counts = [...new Set(valid)].map((k) => [k, valid.filter((x) => x === k).length] as const).sort((a, b) => b[1] - a[1]);
    // Godkänt: minst 3 röster OCH strikt flest (ingen delad topp).
    const ok = !!counts[0] && counts[0][1] >= 3 && (counts[1]?.[1] ?? 0) < counts[0][1];
    return { counts, top: counts[0] ?? null, ok, n: valid.length };
  };
  const freeKeys = [votes.nemotron.key, votes.gemma4.key, votes.muse.key].filter(Boolean);
  if (freeKeys.length >= 3 && freeKeys.every((k) => k === freeKeys[0])) stats.freeOnly++;
  else {
    // Steg 2: betald OpenRouter (+ lokala Qwen4 parallellt).
    const QWEN_WAIT_MS = Number(process.env.CONS_QWEN_WAIT_MS ?? 120_000);
    const orReason = (model: string) => chat(OR, orHeaders, { model, messages, max_tokens: 3000, temperature: 0, provider: { data_collection: "deny" }, reasoning: { enabled: true, effort: "low" } }, 60_000, 1);
    const [luna, gemmaP, glmP, qwen] = await Promise.all([
      chat(OR, orHeaders, orBody(LUNA)),
      votes.gemma4.key ? Promise.resolve(null) : chat(OR, orHeaders, orBody(GEMMA)),
      orReason(GLM),
      Promise.race([
        callLocalLlm(content).then((t) => (t ? { text: t, cost: 0 } : null)).catch(() => null),
        new Promise<null>((r) => setTimeout(() => r(null), QWEN_WAIT_MS)),
      ]),
    ]);
    stats.costUsd += (luna?.cost ?? 0) + (gemmaP?.cost ?? 0) + (glmP?.cost ?? 0);
    if (glmP) votes.glm = pick(glmP.text);
    if (luna) votes.luna = pick(luna.text);
    if (gemmaP) votes.gemma4 = pick(gemmaP.text);
    if (qwen) votes.qwen4 = pick(qwen.text);
    // Qwen4 delas med schedulerns klassning: uteblev svar OCH ingen majoritet -> spara inget, ta om nästa varv.
    if (!qwen && !tally().ok) { stats.skipped++; return; }
    if (!tally().ok) {
      // Steg 3: Claude (Haiku 5.5) som sista domare.
      const haiku = await chat(OR, orHeaders, orBody(HAIKU));
      if (haiku) { votes.haiku = pick(haiku.text); stats.costUsd += haiku.cost; stats.haiku++; }
    }
    // Steg 4: fortfarande ingen konsensus -> fler tillverkare (Amazon Nova, Z.ai GLM) tills strikt flest med >=3 röster.
    if (!tally().ok) {
      const extra = (model: string) => chat(OR, orHeaders, { model, messages, max_tokens: 3000, temperature: 0, provider: { data_collection: "deny" }, reasoning: { enabled: true, effort: "low" } }, 60_000, 1);
      const nova = await extra(NOVA);
      const glm = null as { text: string; cost: number } | null;
      if (nova) { votes.nova = pick(nova.text); stats.costUsd += nova.cost; }
      if (glm) { votes.glm = pick(glm.text); stats.costUsd += glm.cost; }
      stats.extra++;
    }
  }
  const t = tally();
  // Färre än 3 giltiga röster → spara INGET och avbryt vid upprepade fel.
  if (t.n < 3) { stats.skipped++; if (++consecutiveFail >= 6) throw new Error("ABORT: för många modellfel (saldo/nyckel/nät?)"); return; }
  consecutiveFail = 0;
  const top = t.top;
  const keys = Object.values(votes).map((v) => v.key);
  const status = t.ok ? "approved" : top && top[1] >= 2 ? "majority" : "disputed";
  stats[status]++;
  if (DRY) { log(`DRY ${status} ${row.house}/${row.external_id} ${JSON.stringify(keys)}`); return; }
  if (status === "approved") {
    const q = [votes.qwen4, votes.luna, votes.muse, votes.gemma4, votes.haiku, votes.nemotron].find((v) => v.key === top![0] && v.attrs) ?? { n: null, attrs: null };
    await pool.query(
      `UPDATE items SET category=$1, category_conf='llm', category_conflict=false, cat_model='consensus4', cat_verified_at=now(), cat_rejected=NULL, category2=$6,
              lot_count=COALESCE($4, lot_count),
              attrs=CASE WHEN $5::jsonb IS NOT NULL THEN COALESCE(items.attrs,'{}'::jsonb) || $5::jsonb ELSE items.attrs END
        WHERE house=$2 AND external_id=$3 AND category_conf IS DISTINCT FROM 'human'`,
      [top![0], row.house, row.external_id, q.n, q.attrs ? JSON.stringify(q.attrs) : null, ((): string | null => { const c: Record<string, number> = {}; for (const k of keys) if (k && k !== top![0]) c[k] = (c[k] ?? 0) + 1; const r2 = Object.entries(c).sort((a, b) => b[1] - a[1])[0]; return r2 && r2[1] >= 2 ? r2[0] : null; })()]);
    await pool.query(
      `INSERT INTO category_votes (house, external_id, votes, status) VALUES ($1,$2,$3::jsonb,'approved')
       ON CONFLICT (house, external_id) DO UPDATE SET votes=EXCLUDED.votes, status='approved', created_at=now()`,
      [row.house, row.external_id, JSON.stringify({ ...votes, previous: row.category, approved: top![0] })]);
  } else {
    await pool.query(
      `INSERT INTO category_votes (house, external_id, votes, status) VALUES ($1,$2,$3::jsonb,$4)
       ON CONFLICT (house, external_id) DO UPDATE SET votes=EXCLUDED.votes, status=EXCLUDED.status, created_at=now()`,
      [row.house, row.external_id, JSON.stringify({ ...votes, current: row.category, ...(RERUN ? { rerun: true } : {}) }), status]);
  }
}

const RERUN = process.env.CONS_RERUN === "1"; // kör om redan röstade men ej godkända (majority/disputed) genom alla steg
const VOTES_SQL = RERUN
  ? "AND EXISTS (SELECT 1 FROM category_votes v WHERE v.house=i.house AND v.external_id=i.external_id AND v.status IN ('majority','disputed') AND NOT (v.votes ? 'rerun'))"
  : "AND NOT EXISTS (SELECT 1 FROM category_votes v WHERE v.house=i.house AND v.external_id=i.external_id)";
const SCOPE_SQL = RERUN ? "(i.category_conf IS DISTINCT FROM 'human')" : process.env.CONS_SCOPE === "all"
  ? "(i.category_conf IS DISTINCT FROM 'human' AND COALESCE(i.cat_model,'') NOT LIKE 'consensus%')"
  : "(i.category_conf IS NULL OR i.category_conf NOT IN ('llm','human'))";
const DAILY = Number(process.env.CONS_DAILY_USD ?? 0); // 0 = ingen dygnsgräns
async function spentToday(): Promise<number> {
  const { rows } = await pool.query(`SELECT value FROM settings WHERE key = 'cons_spent_' || to_char(now() AT TIME ZONE 'utc','YYYYMMDD')`);
  return Number(rows[0]?.value ?? 0);
}
async function addSpent(usd: number): Promise<void> {
  await pool.query(`INSERT INTO settings (key, value) VALUES ('cons_spent_' || to_char(now() AT TIME ZONE 'utc','YYYYMMDD'), $1::text)
    ON CONFLICT (key) DO UPDATE SET value = (settings.value::numeric + $1::numeric)::text`, [usd]);
}
const attempted = new Set<string>();
async function candidates(n: number): Promise<Row[]> {
  const { rows } = await pool.query(
    `SELECT i.house, i.external_id, i.title, left(i.description, 300) AS description, i.raw, i.category,
            (SELECT m.url FROM media m WHERE m.house=i.house AND m.owner_type='item' AND m.owner_external_id=i.external_id
               AND m.kind='image' ORDER BY m.sort NULLS LAST LIMIT 1) AS image
       FROM items i
      WHERE i.status = 'active' AND i.title IS NOT NULL AND ${SCOPE_SQL}
        AND EXISTS (SELECT 1 FROM media m WHERE m.house=i.house AND m.owner_type='item' AND m.owner_external_id=i.external_id AND m.kind='image')
        AND i.house NOT IN (SELECT jsonb_array_elements_text(value::jsonb) FROM settings WHERE key='hidden_houses')
        AND NOT (i.house || '/' || i.external_id = ANY($2::text[]))
        ${VOTES_SQL}
      ORDER BY i.category_conflict DESC, cat_conf_rank(i.category_conf) ASC, i.ends_at ASC NULLS LAST
      LIMIT $1`, [n, [...attempted]]);
  for (const r of rows) attempted.add(`${r.house}/${r.external_id}`);
  return rows as Row[];
}

async function main(): Promise<void> {
  for (const k of ["NVIDIA_API_KEY", "OPENROUTER_API_KEY"]) if (!process.env[k]) { console.error(`${k} saknas`); process.exit(1); }
  await ensureTable();
  let done = 0, lastSpent = 0;
  for (;;) {
    if (DAILY > 0 && (await spentToday()) >= DAILY) { log(`dygnstak ${DAILY} USD nått - väntar`); break; }
    if (stats.costUsd >= MAX_USD) { log(`kostnadsspärr ${MAX_USD} USD nådd - stannar`); break; }
    const rows = await candidates(Math.min(20, LIMIT > 0 ? LIMIT - done : 20));
    if (rows.length === 0) break;
    const idx = { i: 0 };
    await Promise.all(Array.from({ length: WORKERS }, async () => { for (;;) { const r = rows[idx.i++]; if (!r) return; await one(r).catch((e) => { log(`fel: ${String(e).slice(0, 100)}`); if (String(e).startsWith("Error: ABORT")) { console.error(String(e)); process.exit(3); } }); } }));
    done += rows.length;
    await addSpent(stats.costUsd - lastSpent); lastSpent = stats.costUsd;
    log(`konsensus: ${JSON.stringify(stats)}`);
    if (LIMIT > 0 && done >= LIMIT) break;
  }
  log(`KLART: ${JSON.stringify(stats)}`);
  await pool.end();
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(2); });
