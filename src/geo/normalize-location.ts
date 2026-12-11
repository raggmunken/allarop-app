/**
 * normalizeToOrt — reduce a raw item.location to an ort (city) or län (county).
 *
 * The raw `location` column stays untouched (the route planner geocodes it for
 * street-level precision). This module computes a display-grade "ort" that the
 * API, facets, and SPA use for filtering and showing on cards.
 *
 * Rules (in order):
 *  1. Strip leading postnr (already done in SQL, but belt-and-suspenders here).
 *  2. Take the part before comma/slash.
 *  3. Venue prefix: "Pantbanken <district>" → map district to city.
 *  4. Street address: if it contains a known city token, extract it;
 *     otherwise look up in STREET_CITY map.
 *  5. Known multi-word orter (Southend on Sea, Upplands Väsby …) → keep.
 *  6. Junk / unresolvable → null (caller falls back to raw or "-").
 */

/** Pantbanken (and similar venue) districts → parent city. */
const VENUE_CITY: Record<string, string> = {
  // City directly
  uppsala: "Uppsala", mölndal: "Mölndal", luleå: "Luleå", karlstad: "Karlstad",
  eskilstuna: "Eskilstuna", västerås: "Västerås", linköping: "Linköping",
  växjö: "Växjö", umeå: "Umeå", kristianstad: "Kristianstad", örebro: "Örebro",
  borlänge: "Borlänge", östersund: "Östersund", sundsvall: "Sundsvall",
  // Districts / malls → parent city
  nordstan: "Göteborg", skanstull: "Stockholm", kista: "Stockholm",
  östermalm: "Stockholm", skärholmen: "Stockholm", triangeln: "Uppsala",
  hallunda: "Uppsala", angered: "Göteborg", centralen: "Stockholm",
  amiralsgatan: "Stockholm", online: "Stockholm",
};

const VENUE_PREFIXES = [
  "pantbanken", "auktionshus", "auktionskammaren", "auktionsverk",
  "auktionsverket", "auktionsbyr", "auktionshall", "auktions",
  "svea", "philea", "effecta", "metropol", "kronofogde",
];

/** Street addresses → city (curated from the 519 unique locations). */
const STREET_CITY: Record<string, string> = {
  "tallhammarsvägen 5": "Uppsala",
  "diagnosvägen 4g": "Uppsala",
  "sjögatan 6 a": "Uppsala",
  "verkstadsvägen 2": "Uppsala",
  "sollentunavägen 227": "Sollentuna",
  "hildedalsgatan 4": "Uppsala",
  "backa bergögata 3": "Göteborg",
  "söderbyvägen 36": "Uppsala",
  "saabvägen 5 (port nevs)": "Göteborg",
  "kemistvägen 10": "Uppsala",
  "lilla bommen 4 a": "Göteborg",
  "svinningevägen 63": "Åkersberga",
  "franska vägen 26": "Uppsala",
  "tennvägen 13 c": "Uppsala",
  "östra köpmansgatan 2 b": "Uppsala",
  "bagges gränd 1": "Uppsala",
  "skiffervägen 6": "Uppsala",
  "prinsgatan 9 a": "Uppsala",
  "södra vägen 11": "Uppsala",
  "svinninge hamn 184 92 åkersberga": "Åkersberga",
  "lantmannagatan 15": "Uppsala",
  "industristubben 7": "Uppsala",
  "lillgatan 1": "Uppsala",
  "odensbacken": "Uppsala",
  "edvard munchs veg": "Oslo",
  "ringvegen 70": "Trondheim",
  "hareid 1": "Hareid",
};

/**
 * Real towns/ort whose name ends in a street-suffix-like substring (…backen, …plan)
 * and would otherwise be misread as a street address. Returned as-is.
 */
const KNOWN_TOWNS = new Set([
  "smedjebacken", "odensbacken", "backa", "härnösand", "södra sandby",
]);

/** Valid multi-word orter to keep as-is (not street addresses). */
const KNOWN_MULTIWORD_ORTS = new Set([
  "southend on sea", "södra sandby", "västra frölunda", "upplands väsby",
  "nykøbing sjælland", "ørum djurs", "lilla edet", "östra göinge",
  "hisings kärra", "sjællands odde", "karup j", "kristiansand s",
  "tornes i romsdal", "kirke såby", "jekabpils",
]);

/** Junk values → drop (return null). */
const JUNK = new Set(["webblager", "okänd ort", ""]);

/**
 * Reduce a raw location string to an ort (city) or county.
 * Returns null if unresolvable (caller should fall back to raw or "-").
 */
export function normalizeToOrt(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) return null;
  let s = raw.trim();

  // 1. Strip leading postnr (5-6 digits, optional space, optional dot).
  s = s.replace(/^\d{3,6}[\s.]?/, "").trim();

  // 2. Take part before comma or slash.
  s = s.split(/[/,]/)[0]!.trim();
  if (!s) return null;

  // 2b. Strip stray postnr fragments: leading "92." (from "818 92. Valbo") and
  // trailing postnr ("Tierp 81596", "Odensbacken 751 26").
  s = s.replace(/^(\d{1,3}\.?\s*)+/, "").trim();
  s = s.replace(/\s+\d{3,6}(?:\s\d{1,2})?\.?$/, "").trim();
  if (!s) return null;

  // 3. Check junk.
  const lower = s.toLowerCase();
  if (JUNK.has(lower)) return null;

  // 4. Venue prefix: "Pantbanken <district>" → city. Loop-strip repeated prefixes
  // (e.g. "Pantbanken Pantbanken Online" → "Online").
  let rest = s;
  for (let i = 0; i < 3; i++) {
    let stripped = false;
    for (const prefix of VENUE_PREFIXES) {
      if (rest.toLowerCase().startsWith(prefix)) {
        rest = rest.slice(prefix.length).trim();
        stripped = true;
        break;
      }
    }
    if (!stripped) break;
  }
  if (rest !== s) {
    const restLower = rest.toLowerCase();
    if (VENUE_CITY[restLower]) return VENUE_CITY[restLower];
    if (rest) return rest;
  }

  // 5. Street address: check STREET_CITY map.
  if (STREET_CITY[lower]) return STREET_CITY[lower];

  // 5b. If it contains a known city token (e.g. "Ringvägen 129 116 61 Stockholm"),
  // extract the trailing city word.
  const CITY_TOKENS = [
    "stockholm", "göteborg", "goteborg", "malmö", "malmo", "uppsala",
    "linköping", "linkoping", "växjö", "växjo", "örebro", "orebro", "gävle",
    "gavle", "helsingborg", "karlstad", "falun", "sundsvall", "umeå", "umea",
    "kalmar", "norrköping", "norrkoping", "lund", "trelleborg", "varberg",
    "halmstad", "karlskrona", "landskrona", "borås", "boras", "jönköping",
    "jonkoping", "skövde", "skovde", "östersund", "ostersund", "luleå",
    "lulea", "skellefteå", "skelleftea", "härnösand", "varnamo",
    "vänersborg", "kungsbacka", "ödåkra", "odakra", "åst", "motala",
    "öskarshamn", "oskarshamn", "katrineholm", "sandviken", "nynäshamn",
    "nynashamn", "sollentuna", "åkersberga", "akersberga",
  ];
  // Tokenize on non-letters (Unicode-aware so å/ä/ö stay in tokens) and match a
  // whole token against the city list — avoids substring hits ("lund" in "Lundby").
  const tokens = s.split(/[^\p{L}]+/u).filter(Boolean);
  for (const c of CITY_TOKENS) {
    const i = tokens.findIndex((t) => t.toLowerCase() === c);
    if (i >= 0) return tokens[i]!;
  }

  // 6. Known multi-word orter → keep as-is (preserve original casing).
  if (KNOWN_MULTIWORD_ORTS.has(lower)) return s;

  // 7. Known towns (e.g. Smedjebacken ends in "backen" but is a real ort).
  if (KNOWN_TOWNS.has(lower)) return s;

  // 8. Single-token or unrecognized multi-word → return as-is if it looks
  // like a plausible city name (no digits, no street suffixes).
  if (!/\d/.test(s) && !/(vägen|gatan|väg|gata|plan|torget|stigen|allén|backen|bergen|gränd|kajen|torg|gärdet|veg|grind|gate)$/i.test(s)) {
    return s;
  }

  // 9. Unresolvable street/junk → null.
  return null;
}
