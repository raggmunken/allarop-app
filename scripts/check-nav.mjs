// Kontrollerar att desktop-listen (inkl. "Mer") och mobil-/surfplattemenyn har exakt samma val på alla sidtyper.
const BASE = process.env.BASE ?? "https://allarop.se";
const pages = ["/", "/slutar-snart", "/guide", "/varde", "/varde/verktyg", "/statistik", "/kategori/verktyg", "/auktioner/klaravik", "/plats/stockholm"];
const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
let bad = 0, ref = null;
for (const p of pages) {
  const html = await (await fetch(BASE + p + "?c=" + Date.now())).text();
  const bar = /<div class="ds-navlinks">([\s\S]*?)<\/details><\/div>/.exec(html), mob = /id="dsMNav"[^>]*>([\s\S]*?)<\/div>/.exec(html);
  const btn = /id="dsMenuBtn"/.test(html);
  if (!bar || !mob || !btn) { console.log("FEL", p, { bar: !!bar, mobil: !!mob, knapp: btn }); bad++; continue; }
  const a = hrefs(bar[1]).sort().join(" "), b = hrefs(mob[1]).sort().join(" ");
  if (a !== b) { console.log("OLIKA", p, "\n  desktop:", a, "\n  mobil:  ", b); bad++; }
  ref ??= b; if (b !== ref) { console.log("AVVIKER från första sidan:", p); bad++; }
}
console.log(bad ? `${bad} problem` : `OK: ${pages.length} sidor har samma menyval (${ref.split(" ").length} st) på desktop och mobil/surfplatta`);
process.exit(bad ? 1 : 0);
