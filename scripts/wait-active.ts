// Exit 0 om inga aktiva objekt (synliga hus) saknar LLM-facit, annars 1. Anvands av classify-ended-loopen.
import { pool } from "../src/db/pool.ts";
const disabled = (process.env.DISABLED_HOUSES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
async function main(): Promise<void> {
  const r = await pool.query<{ house: string; n: string }>(
    `SELECT house, count(*) n FROM items WHERE status='active'
       AND house NOT IN (SELECT jsonb_array_elements_text(value::jsonb) FROM settings WHERE key='hidden_houses')
       AND NOT (house = ANY($1::text[]))
       AND (category_conf IS NULL OR category_conf <> 'llm')
       AND category_conf IS DISTINCT FROM 'human'
     GROUP BY house ORDER BY 2 DESC`, [disabled]);
  const total = r.rows.reduce((a, x) => a + Number(x.n), 0);
  console.log(`aktiva utan LLM-facit: ${total}`, r.rows.slice(0, 6).map((x) => `${x.house}=${x.n}`).join(" "));
  await pool.end();
  process.exit(total === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
