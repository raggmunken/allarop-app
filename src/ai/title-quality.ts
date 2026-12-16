/**
 * Titelkvalitet: är titeln ett riktigt föremålsnamn, eller skräp från scrapern?
 * Skräptitlar ("UTGÅR", "2059849", URL:er) får inte klassa objektet och får inte lära
 * lexikonet fel. Generiska mönster, inga per-fall-ord utöver en kort lista statusord.
 */
export type TitleQuality = { ok: true } | { ok: false; reason: string };

const STATUS_ONLY = /^(utgår|utgått|avbruten|avbrutet|inställd|inställt|såld|ej såld|återkallad|ingen titel|-+)$/i;

export function titleQuality(title: string | null | undefined): TitleQuality {
  const t = (title ?? "").trim();
  if (t.length === 0) return { ok: false, reason: "tom" };
  if (STATUS_ONLY.test(t)) return { ok: false, reason: "statusord" };
  if (/^[\d\s.,:;\-_/]+$/.test(t)) return { ok: false, reason: "bara siffror" };
  if (/^(https?:\/\/|www\.|\/[\w-]+\/)/i.test(t) || /\/auktion\//i.test(t)) return { ok: false, reason: "url/sökväg" };
  const letters = (t.match(/\p{L}/gu) ?? []).length;
  if (letters < 3) return { ok: false, reason: "för få bokstäver" };
  return { ok: true };
}

// Självtest: exempel från riktiga titlar i databasen (2026-12-12).
export function selfTest(): void {
  const bad = ["UTGÅR", "2059849", "28443", "/auktion/fynd--favoriter-realtidsauktion/40", "  ", "Ab", "https://x.se/a"];
  const good = ["JULPYNT, 6 delar.", "Gipsskruv 4.2x19mm", "Audi A4 Avant", "Ca 10.000 st Hårdgipsskruv"];
  for (const b of bad) if (titleQuality(b).ok) throw new Error(`should be bad: ${b}`);
  for (const g of good) if (!titleQuality(g).ok) throw new Error(`should be good: ${g}`);
}
