/**
 * Kategorikontroll (owner 2026-12-10): en snabb ja/nej-granskning av redan klassade objekt med
 * NVIDIA:s GRATIS hostade modell (nemotron-3.5-lightning, ~2 s per 30 objekt). Bara publik
 * annonsdata (titel + kort beskrivning + kategori) skickas.
 *
 * Testat på 30 riktiga objekt med 10 medvetet felaktiga kategorier: 10/10 fångade, 2/20 falsklarm
 * (gränsfall). Nej → objektet skickas tillbaka till den lokala klassningen (conf 'text'), som
 * väljer kategori igen. Varje objekt granskas en gång (cat_verified_at).
 *
 *   NVIDIA_API_KEY          krävs (annars av)
 *   CAT_VERIFY_MODEL        default nvidia/nemotron-3.5-lightning-30b-a3b
 *   CAT_VERIFY_BATCH        default 30
 */

import { pool } from "../db/pool.ts";
import { TAXONOMY } from "../categories/taxonomy.ts";

const URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const MODEL = process.env.CAT_VERIFY_MODEL ?? "nvidia/nemotron-3.5-lightning-30b-a3b";

export function catVerifyConfigured(): boolean {
  return !!process.env.NVIDIA_API_KEY;
}

function labelMap(): Map<string, string> {
  const m = new Map<string, string>();
  for (const main of TAXONOMY) for (const s of main.subs) m.set(`${main.key}/${s.key}`, `${main.label} › ${s.label}`);
  return m;
}

let schemaReady = false;
async function ensureSchema(): Promise<void> {
  if (schemaReady) return;
  await pool.query(`ALTER TABLE items ADD COLUMN IF NOT EXISTS cat_verified_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE items ADD COLUMN IF NOT EXISTS cat_verify_rejects INTEGER NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE items ADD COLUMN IF NOT EXISTS cat_rejected TEXT`);
  schemaReady = true;
}

/** Ett nej: ta bort de felaktiga kategoriernas röster för objektets titel-tokens ur lexikonet
 * och flytta objektet till ovrigt/diverse, så att den lokala modellen väljer på nytt. */
async function learnFromNo(rejected: { id: string; title: string; category: string }[]): Promise<void> {
  const tokensOf = (await import("../categories/learned.ts")).tokensOf;
  const tokens: string[] = [];
  const cats: string[] = [];
  for (const r of rejected) {
    for (const t of tokensOf(r.title)) { tokens.push(t); cats.push(r.category); }
  }
  if (tokens.length) {
    await pool.query(
      `UPDATE learned_tokens lt SET seen = lt.seen - u.n
         FROM (SELECT t, c, count(*) AS n FROM unnest($1::text[], $2::text[]) AS u(t, c) GROUP BY t, c) u
        WHERE lt.token = u.t AND lt.category = u.c`,
      [tokens, cats],
    );
    await pool.query(`DELETE FROM learned_tokens WHERE seen <= 0`);
  }
  await pool.query(
    `UPDATE items SET cat_verified_at=NULL, cat_rejected=category, category='ovrigt/diverse',
            category_conf='text', cat_verify_rejects=cat_verify_rejects+1
     WHERE id = ANY($1::bigint[]) AND category_conf IS DISTINCT FROM 'human'`,
    [rejected.map((r) => r.id)],
  );
}

export interface VerifyPassResult { checked: number; rejected: number; remaining: number }

export async function verifyCategoriesPass(limit = Number(process.env.CAT_VERIFY_BATCH ?? 30)): Promise<VerifyPassResult | null> {
  if (!catVerifyConfigured()) return null;
  await ensureSchema();
  const { rows } = await pool.query<{ id: string; title: string; description: string | null; category: string }>(
    `SELECT id, title, left(description, 200) AS description, category
     FROM items
     WHERE status='active' AND title IS NOT NULL AND category IS NOT NULL
       AND category NOT LIKE 'ovrigt/%'
       AND category_conf IS DISTINCT FROM 'human'
       AND COALESCE(cat_model,'') NOT LIKE 'consensus%' -- konsensusbeslut (flera modeller) rörs inte av den enkla ja/nej-kontrollen
       AND cat_verified_at IS NULL
       AND (cat_rejected IS NULL OR category IS DISTINCT FROM cat_rejected)
       AND house NOT IN (SELECT jsonb_array_elements_text(value::jsonb) FROM settings WHERE key='hidden_houses')
     ORDER BY ends_at ASC NULLS LAST
     LIMIT $1`,
    [limit],
  );
  if (rows.length === 0) return { checked: 0, rejected: 0, remaining: 0 };

  const labels = labelMap();
  const cut = (s: string | null | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const lines = rows
    .map((r, i) => `${i}: "${cut(r.title, 120)}"${r.description ? ` - ${cut(r.description, 160)}` : ""} => kategori: ${labels.get(r.category) ?? r.category}`)
    .join("\n");
  const prompt =
    "Du granskar kategorier för svenska auktionsobjekt. För varje rad: stämmer den angivna kategorin " +
    "för objektet? Svara ja om den är rimlig, nej om den är fel.\n\n" + lines +
    '\n\nSvara med ENDAST en JSON-array utan kodblock: [{"i":0,"ok":true},...] - en post per rad.';

  const res = await fetch(URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      max_tokens: 2000,
      messages: [{ role: "system", content: "/no_think" }, { role: "user", content: prompt }],
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`NVIDIA HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 160)}`);
  const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = (j.choices?.[0]?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "");
  const m = text.match(/\[\s*\{[\s\S]*\}\s*\]/);
  if (!m) throw new Error("NVIDIA: inget JSON-svar");
  const verdict = new Map<number, boolean>();
  for (const a of JSON.parse(m[0]) as { i: number; ok: boolean }[]) {
    if (Number.isInteger(a.i) && typeof a.ok === "boolean") verdict.set(a.i, a.ok);
  }

  const okIds: string[] = [];
  const badIds: string[] = [];
  rows.forEach((r, i) => {
    const v = verdict.get(i);
    if (v === true) okIds.push(r.id);
    else if (v === false) badIds.push(r.id);
  });
  if (okIds.length) await pool.query(`UPDATE items SET cat_verified_at=now() WHERE id = ANY($1::bigint[])`, [okIds]);
  // Nej → tillbaka till den lokala klassningen (conf 'text' plockas av textpasset).
  if (badIds.length) await learnFromNo(rows.filter((r) => badIds.includes(r.id)));
  const left = await pool.query<{ n: string }>(
    `SELECT count(*) n FROM items WHERE status='active' AND category_conf IN ('llm','learned','house')
       AND category NOT LIKE 'ovrigt/%' AND cat_verified_at IS NULL
       AND house NOT IN (SELECT jsonb_array_elements_text(value::jsonb) FROM settings WHERE key='hidden_houses')`,
  );
  return { checked: okIds.length + badIds.length, rejected: badIds.length, remaining: Number(left.rows[0]?.n ?? 0) };
}
