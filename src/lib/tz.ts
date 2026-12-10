/**
 * Delad Europe/Stockholm → UTC-konvertering för connectors som skrapar svensk
 * lokaltid utan zon-info (HTML/text, inte en riktig ISO/unix-källa).
 *
 * 2026-08-07: flera connectors (Tovek, BNA, Sikö, Metropol, Pantbanken, GAK,
 * Blinto, Netauktion, PS Auction) hade var sin ad-hoc "grov DST"-gissning
 * (`month >= 3 && month <= 9 ? 2 : 1`) som antar att sommartid börjar/slutar på
 * kalendermånadsgränser. Verklig EU-DST byter sista söndagen i mars/oktober,
 * MITT i månaden - så gissningen blev fel ~en vecka runt varje skifte (och för
 * Tovek, som saknade konvertering helt, ALLTID fel). En redan avslutad auktion
 * kunde då visa "X kvar" på sajten. Denna modul ersätter alla ad-hoc-gissningar
 * med en Intl-baserad rond-trip (riktig IANA-tidszonsdata, DST-medveten).
 */

function stockholmOffsetMsAt(utcMs: number): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: "Europe/Stockholm", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const parts = dtf.formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asIfStockholm = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return asIfStockholm - utcMs;
}

/**
 * Redan uppdelade svensk-lokaltid-komponenter (månad 0-indexerad, som Date.UTC)
 * → korrekt UTC ISO-sträng. Rond-trip i två iterationer: den första gissningen kan
 * hamna på fel sida av ett DST-skifte (offset beräknas vid GISSAD utc-tid, inte den
 * sanna); en andra iteration med den förbättrade uppskattningen konvergerar korrekt
 * utom under den dubbeltydiga "faller tillbaka"-timmen (en gång/år, ovaljbar utan
 * extra info - accepterat, som för Tovek).
 */
export function stockholmComponentsToUtcIso(
  y: number, month0: number, d: number, hh: number, mi: number, ss = 0,
): string {
  const guessUtcMs = Date.UTC(y, month0, d, hh, mi, ss);
  const offset1 = stockholmOffsetMsAt(guessUtcMs);
  const offset2 = stockholmOffsetMsAt(guessUtcMs - offset1);
  return new Date(guessUtcMs - offset2).toISOString();
}

/** Svensk lokaltid som "YYYY-MM-DD HH:MM[:SS]" (mellanslag eller "T") → UTC ISO. */
export function stockholmToUtcIso(naive: string): string | null {
  const m = /(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(naive);
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss] = m;
  return stockholmComponentsToUtcIso(
    Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mi), ss ? Number(ss) : 0,
  );
}
