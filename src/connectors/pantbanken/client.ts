import { stockholmComponentsToUtcIso } from "../../lib/tz.ts";

/**
 * Pantbanken Sverige (pantbanken.se) - pantauktioner: klockor, smycken, guld, design.
 * RENT SSR (Concrete-CMS), ingen browser: /auktioner/?offset=N&length=M listar objekten
 * (length upp till 500 → hela aktiva katalogen ~4700 i ~10 sidor). Korten bär ALLT server-
 * side: titel, bild, EXAKT sluttid (`.stanger` = "YYYY-MM-DD HH:MM:SS" svensk lokaltid,
 * JS gör om den till nedräkning i browsern), aktuellt bud, budledarens alias + antal bud.
 * Objekt-id = f_id. Detalj: /auktioner/visa-auktionsvara/?f_id=X (behövs ej - korten räcker).
 * Köparprovision = 15 % på antaget bud (inkl moms) → total = bud * 1,15.
 */

const BASE = "https://www.pantbanken.se";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36";

export interface PantItem {
  id: string; // f_id
  title: string;
  image: string | null;
  auctionNumber: string | null; // "SE27.20260701.A4976" (prefix = säljande kontor)
  /** Vinnande bud i kr, eller null om inga bud lagts än. */
  currentBid: number | null;
  /** Lägsta giltiga bud: utropspris (inga bud) resp. nästa krav = bud+höjning (har bud). */
  minBid: number | null;
  /** Antal bud (0 om inga). */
  bidCount: number;
  /** Budledarens alias, eller null om inga bud. Pantbanken exponerar aliaset (ej id). */
  leaderName: string | null;
  endsAt: string | null; // ISO UTC
  /** Säljande kontor ur shop-kortet (t.ex. "Fridhemsplan"). */
  office?: string | null;
}

/** Avkoda de fåtaliga HTML-entiteter som kan förekomma; rå-HTML är annars UTF-8. */
function decode(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&aring;/g, "å").replace(/&auml;/g, "ä").replace(/&ouml;/g, "ö")
    .replace(/&Aring;/g, "Å").replace(/&Auml;/g, "Ä").replace(/&Ouml;/g, "Ö")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "25 000 kr" / "1&nbsp;300 kr" → 25000 / 1300. Null om inget tal. */
function kr(s: string | null | undefined): number | null {
  if (!s) return null;
  const n = Number(s.replace(/[^\d]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** "2026-07-01 16:02:30" (svensk lokaltid, ur `.stanger`) → UTC-ISO. */
export function datetimeToIso(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const m = /(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(raw);
  if (!m) return null;
  const [, y, mo, d, hh, mi, ss] = m;
  const month = Number(mo) - 1;
  return stockholmComponentsToUtcIso(Number(y), month, Number(d), Number(hh), Number(mi), ss ? Number(ss) : 0);
}

/** Ren parser: en listsidas HTML → objekt + totalt antal träffar. */
export function parseListing(html: string): { items: PantItem[]; total: number } {
  const total = (() => {
    const m = /Träffar:\s*<\/strong>\s*([\d   ]+)/.exec(html);
    return m ? Number(m[1]!.replace(/[^\d]/g, "")) || 0 : 0;
  })();

  const items: PantItem[] = [];
  const blocks = html.split(/(?=<div class="varubild">)/).slice(1);
  for (const b of blocks) {
    const id = (/f_id=(\d+)/.exec(b) ?? [])[1];
    if (!id) continue;
    const imgM = /<img\s+src="([^"]*imagehandler[^"]+)"/i.exec(b);
    const title =
      decode((/<h5><a class="vara"[^>]*>([\s\S]*?)<\/a>/i.exec(b) ?? [])[1] ?? "") ||
      decode((/alt="([^"]+)"/i.exec(b) ?? [])[1] ?? "") ||
      `Pantbanken ${id}`;
    const auctionNumber = decode((/auktionsnummer">Auktionsnummer:\s*([^<]+)/i.exec(b) ?? [])[1] ?? "") || null;
    const budValue = kr((/aktuellt_bud current-bid">([^<]+)/i.exec(b) ?? [])[1]);
    const startBud = kr((/name="start_bud"[^>]*value="(\d+)"/i.exec(b) ?? [])[1]);
    const leaderRaw = ((/bid-leader">([^<]*)/i.exec(b) ?? [])[1] ?? "").trim();
    const nbidsRaw = ((/num-bids">([^<]*)/i.exec(b) ?? [])[1] ?? "").trim();
    const endsAt = datetimeToIso((/class="stanger">([^<]+)/i.exec(b) ?? [])[1]);

    const hasBids = leaderRaw !== "" && leaderRaw !== "-";
    const bidCount = hasBids ? Number(nbidsRaw.replace(/[^\d]/g, "")) || 1 : 0;

    items.push({
      id,
      title,
      image: imgM ? imgM[1]! : null,
      auctionNumber,
      // Har bud: visat bud = vinnande bud, start_bud = nästa krav. Inga bud: visat = utrop = start_bud.
      currentBid: hasBids ? budValue : null,
      minBid: hasBids ? startBud : budValue,
      bidCount,
      leaderName: hasBids ? leaderRaw : null,
      endsAt,
    });
  }
  return { items, total };
}

/**
 * Objektsidans "Objektinformation"-tabell (varuinfotabell) → beskrivningstext.
 * Pris-/tidsrader (Utropspris/Aktuellt bud/Stänger/Provision) hoppas över - de är
 * redan strukturerade fält; kvar blir Auktnr, Varukategori, Kontor, Auktionstyp, Frakt.
 */
export function parseItemInfo(html: string): string | null {
  const SKIP = /utropspris|aktuellt bud|stänger|provision/i;
  const rows: string[] = [];
  for (const m of html.matchAll(/class="varurubrik">([^<]+)<\/td>\s*<td class="varuvarde">([^<]*)</gi)) {
    const k = decode(m[1]!).trim();
    const v = decode(m[2]!).trim();
    if (k && v && !SKIP.test(k)) rows.push(`${k}: ${v}`);
  }
  return rows.length ? rows.join("\n") : null;
}

async function get(path: string): Promise<string> {
  const res = await fetch(`${BASE}${path}`, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`Pantbanken HTTP ${res.status} ${path}`);
  return res.text();
}

/** Hela galleriet ur objektsidan (imagehandler-URL:er), dedup + ordning. */
export function parseGallery(html: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of html.matchAll(/https:\/\/imagehandler\.pantbanken\.se\/varubilder\/[^\s"'<>]+\.(?:jpe?g|png|webp)/gi)) {
    const u = m[0];
    if (!seen.has(u)) { seen.add(u); out.push(u); }
  }
  return out;
}

const SHOP = "https://shop.pantbanken.se";

/**
 * Nya auktionssidan (shop.pantbanken.se/auction, 2026-12): SSR-kort med
 * x-data="auctionDataPresenter({ auctionItemId: N })". Kortet bär kategori, kontor,
 * auktionsnummer, titel, beskrivning, stängningstid (svensk lokaltid) och ett pris.
 * Bud/budledare fylls i av SignalR i webbläsaren och finns INTE i SSR → priset tolkas
 * som lägsta giltiga bud (utrop eller nästa krav). Bilder: <img alt="Bild av vara {nr} (i/n)">.
 * Id:t prefixas "s" så det inte krockar med gamla f_id från www.pantbanken.se.
 */
export function parseShopListing(html: string): { items: PantItem[]; total: number } {
  const text = (s: string | undefined) => decode((s ?? "").replace(/<[^>]+>/g, " "));
  const byId = new Map<string, string>();
  const re = /x-data="auctionDataPresenter\(\{ auctionItemId: (\d+) \}\)"/g;
  const hits = [...html.matchAll(re)];
  for (let i = 0; i < hits.length; i++) {
    const id = hits[i]![1]!;
    const seg = html.slice(hits[i]!.index!, i + 1 < hits.length ? hits[i + 1]!.index! : undefined);
    // Ett kort har flera presenter-block (text, pris, bilder) → slå ihop alla per id.
    byId.set(id, (byId.get(id) ?? "") + seg);
  }
  const items: PantItem[] = [];
  for (const [id, seg] of byId) {
    const links = [...seg.matchAll(new RegExp(`<a[^>]*href="/auction/show/${id}"[^>]*>([\\s\\S]*?)</a>`, "g"))].map((m) => text(m[1]));
    const title = text((/<h2[^>]*>([\s\S]*?)<\/h2>/.exec(seg) ?? [])[1]);
    const auctionNumber = links.find((l) => /^SE[\w.]+$/i.test(l)) ?? null;
    const price = links.find((l) => /\d\s*kr$/i.test(l)) ?? null;
    const closes = (/(\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2})?)/.exec(seg) ?? [])[1] ?? null;
    // Kortets två första <span>-rader: "Kategori / Under" och kontoret.
    const spans = [...seg.matchAll(/<span[^>]*>\s*([^<]{2,60}?)\s*<\/span>/g)].map((m) => decode(m[1]!));
    const office = spans.find((t, i) => i > 0 && spans[i - 1]!.includes(" / ") && !/\d/.test(t)) ?? null;
    let image: string | null = null;
    if (auctionNumber) {
      const esc = auctionNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const img = new RegExp(`<img[^>]*src="(https://imagehandler\\.pantbanken\\.se/[^"]+)"[^>]*alt="Bild av vara ${esc}(?: \\(1/\\d+\\))?"`).exec(html);
      image = img ? img[1]!.replace(/&amp;/g, "&") : null;
    }
    items.push({
      id: `s${id}`,
      title,
      image,
      auctionNumber,
      currentBid: null,
      minBid: kr(price),
      bidCount: 0,
      leaderName: null,
      endsAt: datetimeToIso(closes),
      office,
    });
  }
  const offsets = [...html.matchAll(/\/auction\?length=(\d+)&amp;offset=(\d+)/g)].map((m) => Number(m[2]) + Number(m[1]));
  const total = offsets.length ? Math.max(...offsets) : items.length;
  return { items, total };
}

/** Objektets URL: nya shoppen för "s"-id, annars gamla www-sidan. */
export function pantItemUrl(id: string): string {
  return id.startsWith("s")
    ? `${SHOP}/auction/show/${id.slice(1)}`
    : `${BASE}/auktioner/visa-auktionsvara/?f_id=${id}`;
}

async function getShop(path: string): Promise<string> {
  const res = await fetch(`${SHOP}${path}`, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`Pantbanken shop HTTP ${res.status} ${path}`);
  return res.text();
}

export class PantbankenClient {
  /** En listsida: objekt + totalt antal (offset/length-paginering, length ≤ 500). */
  async fetchListing(page: number, perPage: number): Promise<{ items: PantItem[]; total: number }> {
    const length = 100; // shop.pantbanken.se listar 100 per sida
    const offset = (Math.max(page, 1) - 1) * length;
    return parseShopListing(await getShop(`/auction?length=${length}&offset=${offset}`));
  }

  /** Objektsidan EN gång per objekt → Objektinformation-tabellen som beskrivning
   * + hela galleriet (imagehandler-bilderna). */
  async fetchDetail(fId: string): Promise<{ description: string | null; images: string[] } | null> {
    try {
      const html = fId.startsWith("s") ? await getShop(`/auction/show/${fId.slice(1)}`) : await get(`/auktioner/visa-auktionsvara/?f_id=${fId}`);
      return { description: parseItemInfo(html), images: parseGallery(html) };
    } catch {
      return null;
    }
  }
}
