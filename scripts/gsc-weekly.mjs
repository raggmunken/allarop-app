// Veckorapport från Search Console (sc-domain:allarop.se) via tjänstkontot i /opt/vibecode/services/.env.
// Skriver aggregat (aldrig nyckeln) till data/gsc/gsc-<datum>.md + latest.md och history.jsonl. Körs veckovis av cron på modu.
import { readFileSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { createSign } from "node:crypto";
const ENV = "/opt/vibecode/services/.env", OUT = process.env.GSC_OUT ?? "/opt/vibecode/apps/allarop/data/gsc", SITE = "sc-domain:allarop.se";
const env = Object.fromEntries(readFileSync(ENV, "utf8").split("\n").filter((l) => /^[A-Z_]+=/.test(l)).map((l) => { const i = l.indexOf("="); return [l.slice(0, i), l.slice(i + 1).replace(/^['"]|['"]$/g, "")]; }));
let raw = env.GSC_SERVICE_ACCOUNT_JSON; if (!raw.trim().startsWith("{")) raw = Buffer.from(raw, "base64").toString();
const k = JSON.parse(raw);
async function token() {
  const now = Math.floor(Date.now() / 1000), b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const un = b({ alg: "RS256", typ: "JWT" }) + "." + b({ iss: k.client_email, scope: "https://www.googleapis.com/auth/webmasters.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3000 });
  const sig = createSign("RSA-SHA256").update(un).sign(k.private_key, "base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: un + "." + sig }) });
  const j = await r.json(); if (!j.access_token) throw new Error("token: " + (j.error ?? "okänt")); return j.access_token;
}
const H = { authorization: "Bearer " + await token(), "content-type": "application/json" };
const site = encodeURIComponent(SITE), day = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
async function q(start, end, body) {
  const r = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${site}/searchAnalytics/query`, { method: "POST", headers: H, body: JSON.stringify({ startDate: start, endDate: end, rowLimit: 250, ...body }) });
  if (r.status !== 200) throw new Error("gsc " + r.status); return (await r.json()).rows ?? [];
}
// GSC släpar ~2-3 dagar: senaste hela 7-dagarsperioden slutar för 3 dagar sedan, jämförs med perioden före.
const e1 = day(3), s1 = day(9), e0 = day(10), s0 = day(16);
const sum = (rows, f = () => true) => rows.filter(f).reduce((a, r) => ({ c: a.c + r.clicks, i: a.i + r.impressions }), { c: 0, i: 0 });
const brand = (r) => /allarop/i.test(r.keys[0]);
const [qNow, qPrev, pNow] = [await q(s1, e1, { dimensions: ["query"] }), await q(s0, e0, { dimensions: ["query"] }), await q(s1, e1, { dimensions: ["page"], rowLimit: 15 })];
const tot = (rows) => sum(rows), nb = (rows) => sum(rows, (r) => !brand(r));
const a = tot(qNow), b = tot(qPrev), an = nb(qNow), bn = nb(qPrev);
const d = (x, y) => (y ? `${x >= y ? "+" : ""}${Math.round(((x - y) / y) * 100)} %` : "–");
let sm = ""; try { const r = await fetch(`https://www.googleapis.com/webmasters/v3/sites/${site}/sitemaps`, { headers: H }); const j = await r.json(); sm = (j.sitemap ?? []).map((x) => `- ${x.path.replace("https://allarop.se", "")}: fel ${x.errors}, varningar ${x.warnings}, senast hämtad ${(x.lastDownloaded ?? "–").slice(0, 10)}`).join("\n"); } catch {}
const top = (rows, n) => rows.filter((r) => !brand(r)).sort((x, y) => y.impressions - x.impressions).slice(0, n).map((r) => `- ${r.keys[0]} — ${Math.round(r.impressions)} vis, ${Math.round(r.clicks)} klick, pos ${r.position.toFixed(1)}`).join("\n");
const md = `# Search Console, vecka ${s1} – ${e1}

| | denna vecka | föregående | förändring |
|---|---|---|---|
| Klick (alla) | ${Math.round(a.c)} | ${Math.round(b.c)} | ${d(a.c, b.c)} |
| Visningar (alla) | ${Math.round(a.i)} | ${Math.round(b.i)} | ${d(a.i, b.i)} |
| **Klick utan "allarop"** | ${Math.round(an.c)} | ${Math.round(bn.c)} | ${d(an.c, bn.c)} |
| **Visningar utan "allarop"** | ${Math.round(an.i)} | ${Math.round(bn.i)} | ${d(an.i, bn.i)} |

## Sökfrågor utan "allarop" (mest visningar)
${top(qNow, 15) || "–"}

## Sidor (mest visningar)
${pNow.sort((x, y) => y.impressions - x.impressions).slice(0, 12).map((r) => `- ${r.keys[0].replace("https://allarop.se", "") || "/"} — ${Math.round(r.impressions)} vis, ${Math.round(r.clicks)} klick, pos ${r.position.toFixed(1)}`).join("\n")}

## Sitemaps
${sm || "–"}
`;
mkdirSync(OUT, { recursive: true });
writeFileSync(`${OUT}/gsc-${e1}.md`, md); writeFileSync(`${OUT}/latest.md`, md);
appendFileSync(`${OUT}/history.jsonl`, JSON.stringify({ week_end: e1, clicks: Math.round(a.c), impressions: Math.round(a.i), nb_clicks: Math.round(an.c), nb_impressions: Math.round(an.i) }) + "\n");
console.log(md.split("\n").slice(0, 9).join("\n"));
