/**
 * GenericConnector - FlatSource, config-driven för alla aktiva hus UTAN dedikerad
 * connector (GENERIC_HOUSES): WordPress + småsajter (oneweb/wix/shopify/squarespace)
 * + nextjs-utan-connector + lauritz + kvd m.fl. Ingen gemensamt API: upptäcka
 * objektlänkar ur hemsidan/nav, hämta varje objektsida, läs JSON-LD (Product /
 * AuctionEvent) eller HTML för pris + sluttid. Plain HTTP (useBrowser → CloakBrowser
 * för Cloudflare-challenge). Best-effort: sites without parseable data yield 0 items.
 */

import {
  FlatSource,
  FlatSourcePage,
  NormalizedAuction,
  NormalizedItem,
  NormalizedMedia,
  RawPayload,
} from "../types.ts";
import { GenericHouseConfig } from "./houses.ts";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const MAX_LOTS = Number(process.env.GENERIC_MAX_LOTS ?? 150);
const CONCURRENCY = Number(process.env.GENERIC_CONCURRENCY ?? 4);
const MAX_LISTING_PAGES = Number(process.env.GENERIC_MAX_LISTING_PAGES ?? 12);
const MAX_PAGINATION = Number(process.env.GENERIC_MAX_PAGINATION ?? 8);

interface GenLot {
  id: string;
  url: string;
  title: string;
  price: number | null;
  endsAt: string | null;
  currency: string | null;
  images: string[];
  raw: unknown;
}

async function get(url: string): Promise<{ status: number; body: string } | null> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
    if (!res.ok) return { status: res.status, body: "" };
    return { status: res.status, body: await res.text() };
  } catch {
    return null;
  }
}

function hostOf(url: string): string {
  const m = url.match(/^https?:\/\/([^/]+)/);
  return m && m[1] ? m[1] : "";
}

function baseOf(url: string): string {
  const m = url.match(/^(https?:\/\/[^/]+)/);
  return m && m[1] ? m[1] : url;
}

function resolve(href: string, base: string): string {
  if (href.startsWith("http")) return href;
  if (href.startsWith("//")) return "https:" + href;
  if (href.startsWith("/")) return base + href;
  return base + "/" + href;
}

/** Heuristics: is this link a lot/item page? */
function looksLikeLot(href: string): boolean {
  if (/\/(css|js|png|jpe?g|webp|svg|gif|ico|xml|rss|feed|pdf|zip)\b/i.test(href)) return false;
  if (/\/(category|tag|feed|wp-|xmlrpc|search|page|author|product\/category|shop|artiklar|nyheter|news|blog)\/?/i.test(href)) return false;
  if (
    /login|signin|sign-up|register|logout|kontakt|contact|om-oss|about|policy|cart|checkout|basket|media|gallery|videos?|frakt|shipping|delivery|terms|villkor|vart|visa/i.test(
      href,
    )
  )
    return false;
  // Strong lot keyword, OR a numeric id in the path (lot URLs are almost always
  // /.../{id} or /{slug}-{id}).
  if (/\/(lot|objekt|item|auktion|rop|auction|inventor|listing)\/?/i.test(href)) return true;
  return /\/\d{3,}/.test(href) || /-\d{3,}\/?$/.test(href);
}

/**
 * Path-like / category / section URLs are NOT lots — e.g. /auktion/kategori/böcker,
 * /auktion/realtime-auction-sunday, /kategori/mobler. These have a separate
 * category/section segment (or a non-lot slug) and would otherwise be ingested as
 * objects with a path as their "title".
 */
function looksLikeCategoryPath(href: string): boolean {
  return /\/(kategori|kategorier|category|categories|cat|section|sektion|realtidsauktion|liveauktion|live|sallauktion|auktionsdag|dagens|auktionsida|auktioner\/[a-z]|auktion\/[a-z])/i.test(href);
}

/** Hitta objektlänkar ur en sida (dedup by id = trailing number or path). */
function extractLots(html: string, base: string): { id: string; url: string }[] {
  const out: { id: string; url: string }[] = [];
  const seen = new Set<string>();
  const re = /href="([^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const hrefRaw = m[1];
    if (!hrefRaw) continue;
    const href = hrefRaw.split("?")[0] ?? "";
    const href2 = href.split("#")[0] ?? "";
    if (!looksLikeLot(href2)) continue;
    if (looksLikeCategoryPath(href2)) continue; // category/section page, not a lot
    const url = resolve(href2, base);
    if (hostOf(url) !== hostOf(base)) continue; // same-site only
    const idm = href2.match(/(\d{3,})/);
    const id = idm && idm[1] ? idm[1] : href2.replace(/^https?:\/\/[^/]+/, "").replace(/\/+$/, "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, url });
    if (out.length >= MAX_LOTS) break;
  }
  return out;
}

/** Heuristics: is this link a LISTING / catalogue page (not a single lot)? */
function looksLikeListing(href: string): boolean {
  if (/\/(css|js|png|jpe?g|webp|svg|gif|ico|xml|rss|feed|pdf|zip)\b/i.test(href)) return false;
  if (/\/(login|signin|sign-up|register|logout|kontakt|contact|om-oss|about|policy|cart|checkout|basket|media|gallery|videos?|frakt|shipping|delivery|terms|villkor|visa|nyheter|news|blog)\b/i.test(href)) return false;
  if (/\/(lot|objekt|item|auktion|rop|auction|inventor|listing|listing\/\d)/i.test(href) && /\/\d{3,}/.test(href)) return false; // a single lot, not a list
  return /\/(auktioner|auktion|auctions|auction|lots|lot|objekt|objekter|items|item|listning|listing|catalog|katalog|inventory|inventories|fordon|cars|vehicles|category|categories|cat|shop|shop\/|products)\b/i.test(
    href,
  );
}

/**
 * Upptäck listing-sidor ur startsidan/nav: the homepage + all same-site listing-links
 * (deduped, capped). Pagination is expanded per-base by fetchPage.
 */
async function discoverListingPages(base: string): Promise<string[]> {
  const home = await get(base + "/");
  const homeBody = home?.body ?? "";
  const homeLots = homeBody ? extractLots(homeBody, base) : [];
  // Homepage alone is enough → no need to crawl listing pages.
  if (homeLots.length >= 30) return [base + "/"];
  const listingLinks: string[] = [];
  if (homeBody) {
    const re = /href="([^"]+)"/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(homeBody))) {
      const href = (m[1] ?? "").split("?")[0]?.split("#")[0] ?? "";
      if (!href || !looksLikeListing(href)) continue;
      const url = resolve(href, base);
      if (hostOf(url) === hostOf(base)) listingLinks.push(url);
    }
  }
  const pages = [...new Set([base + "/", ...listingLinks])].slice(0, MAX_LISTING_PAGES);
  return pages;
}

/**
 * Page-N URL candidates for a listing base, across the common schemes (query
 * ?page=N / ?p=N / ?start=N / ?offset=N, and path /page/N/). `n=1` = the base itself.
 */
function listingPageUrls(baseListing: string, n: number): string[] {
  if (n <= 1) return [baseListing];
  const out: string[] = [];
  try {
    const u = new URL(baseListing);
    const base = u.origin + u.pathname;
    if (u.searchParams.has("page") || u.searchParams.has("p")) return []; // already paginated
    for (const key of ["page", "p", "start", "offset"]) {
      const q = new URL(base);
      q.searchParams.set(key, String(n));
      out.push(q.toString());
    }
    out.push(`${base.replace(/\/$/, "")}/page/${n}/`);
    out.push(`${base.replace(/\/$/, "")}/page/${n}`);
  } catch {
    /* ignore */
  }
  return out;
}

function firstNum(v: unknown): number | null {
  if (typeof v === "number" && isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v.replace(/[^\d.-]/g, ""));
    if (isFinite(n)) return n;
  }
  return null;
}

/** ISO-ish from various end-time formats. */
function toIso(s: string | null): string | null {
  if (!s) return null;
  const t = s.trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(t)) return t;
  // "17/12 2026 19:10" (sv) or "17-12-2026"
  const m = t.match(/(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
  if (m && m[1] && m[2] && m[3]) {
    const dt = new Date(
      Number(m[3]),
      Number(m[2]) - 1,
      Number(m[1]),
      m[4] ? Number(m[4]) : 0,
      m[5] ? Number(m[5]) : 0,
    );
    if (!isNaN(dt.getTime())) return dt.toISOString();
  }
  const d = new Date(t);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

/** Parsa JSON-LD ur en objektsida → pris/sluttid/bild. */
function parseJsonLd(html: string): {
  title: string;
  price: number | null;
  endsAt: string | null;
  currency: string | null;
  images: string[];
  raw: unknown;
} | null {
  const blocks: unknown[] = [];
  const re = /<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const raw = m[1];
    if (!raw) continue;
    try {
      blocks.push(JSON.parse(raw));
    } catch {
      /* ignore */
    }
  }
  const flat = blocks.flatMap((b) => (Array.isArray(b) ? b : [b])) as Record<string, unknown>[];
  const prod =
    flat.find((b) => b && b["@type"] === "Product" && b.offers) ??
    flat.find((b) => b && b["@type"] === "AuctionEvent") ??
    flat.find((b) => b && b["@type"] === "Product");
  if (!prod) return null;
  const offers = (prod.offers as Record<string, unknown> | undefined) ?? {};
  const img = prod.image;
  const images = (Array.isArray(img) ? img : img ? [img] : []) as string[];
  const price = firstNum(offers.price) ?? firstNum(prod.price) ?? firstNum(prod.lowPrice) ?? null;
  const endsAt = toIso(
    ((offers.priceValidUntil ?? prod.endDate ?? prod.endTime) as string | null | undefined) ?? null,
  );
  return {
    title: String(prod.name ?? ""),
    price,
    endsAt,
    currency: ((offers.priceCurrency ?? prod.priceCurrency) as string | null | undefined) ?? null,
    images,
    raw: prod,
  };
}

/**
 * Page <title> as a title fallback. Returns null for empty or error/generic pages
 * (404, "Service unavailable", "Not found") so a bot-walled lot page is NOT ingested
 * with a junk title — it falls through to the id and is then rejected by buildLot.
 */
function parseTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m || !m[1]) return null;
  const t = m[1].replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
  if (!t) return null;
  if (/service unavailable|not found|404|error|sida finns inte|ej hittad|inaktiverad|under construction/i.test(t)) return null;
  return t;
}

/** HTML-fallback: price (kr/SEK) + end time from visible text. */
function parseHtml(html: string): { price: number | null; endsAt: string | null } {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&");
  let price: number | null = null;
  const pm = text.match(/(\d[\d\s]{1,12})\s*(kr|SEK|:-)/i);
  if (pm && pm[1]) price = Number(pm[1].replace(/[^\d]/g, "")) || null;
  let endsAt: string | null = null;
  const em = text.match(
    /(slut|ends?|avslut|stängs|deadline)[^\d]{0,20}(\d{1,2}[\/-]\d{1,2}[\/-]\d{4}(?:\s+\d{1,2}:\d{2})?)/i,
  );
  if (em && em[2]) endsAt = toIso(em[2]);
  return { price, endsAt };
}

function mapMedia(lot: GenLot): NormalizedMedia[] {
  return lot.images.map((u, i) => ({ kind: "image", url: u, sort: i + 1 }));
}

function mapAuction(lot: GenLot, cfg: GenericHouseConfig): NormalizedAuction {
  return {
    house: cfg.key,
    externalId: lot.id,
    title: lot.title || cfg.name,
    sourceUrl: lot.url,
  };
}

function mapItem(lot: GenLot, cfg: GenericHouseConfig, now = new Date()): NormalizedItem {
  const ended = lot.endsAt != null && new Date(lot.endsAt).getTime() <= now.getTime();
  return {
    house: cfg.key,
    externalId: lot.id,
    partExternalId: lot.id,
    auctionExternalId: lot.id,
    title: lot.title || "Objekt " + lot.id,
    status: ended ? "ended" : "active",
    endsAt: lot.endsAt,
    currentBid: lot.price,
    currency: lot.currency,
    seller: cfg.name,
    media: mapMedia(lot),
    sourceUrl: lot.url,
    raw: { lot } as unknown as RawPayload,
  };
}

async function mapWithConcurrency<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      await fn(items[i] as T);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

export class GenericConnector implements FlatSource {
  readonly house: string;
  readonly hasEndedArchive = false;
  private readonly cfg: GenericHouseConfig;
  /** Cache of discovered listing pages (stable within a run; refreshed on demand). */
  private listingPages: string[] | null = null;

  constructor(cfg: GenericHouseConfig) {
    this.cfg = cfg;
    this.house = cfg.key;
  }

  private async listingPagesCached(): Promise<string[]> {
    if (!this.listingPages) this.listingPages = await discoverListingPages(baseOf(this.cfg.baseUrl));
    return this.listingPages;
  }

  /** Build one GenLot from a lot URL (fetch + JSON-LD/HTML parse). Null if no data. */
  private async buildLot(l: { id: string; url: string }): Promise<GenLot | null> {
    const resp = await get(l.url);
    if (!resp || !resp.body) return null;
    const ld = parseJsonLd(resp.body);
    const h = parseHtml(resp.body);
    // Prefer JSON-LD title, then a real page <title>, then nothing. A bare numeric id
    // is NOT a usable title (it means the page had no parseable name) → reject it.
    const title = ld?.title || parseTitle(resp.body) || "";
    if (!title) return null;
    const lot: GenLot = {
      id: l.id,
      url: l.url,
      title,
      price: ld?.price ?? h.price,
      endsAt: ld?.endsAt ?? h.endsAt,
      currency: ld?.currency ?? "SEK",
      images: ld?.images ?? [],
      raw: ld?.raw ?? null,
    };
    // Only keep lots that carry at least a price or an end time.
    if (lot.price == null && lot.endsAt == null) return null;
    return lot;
  }

  async fetchPage(_opts: { ended?: boolean; page?: number; perPage?: number } = {}): Promise<FlatSourcePage> {
    const base = baseOf(this.cfg.baseUrl);
    const pageBases = await this.listingPagesCached();

    // Collect lot links across every listing page + its pagination (deduped by id).
    const lots: { id: string; url: string }[] = [];
    const seenLot = new Set<string>();
    const addLots = (body: string): boolean => {
      for (const l of extractLots(body, base)) {
        if (!seenLot.has(l.id)) {
          seenLot.add(l.id);
          lots.push(l);
        }
      }
      return lots.length < MAX_LOTS;
    };

    for (const pb of pageBases) {
      for (let n = 1; n <= MAX_PAGINATION && lots.length < MAX_LOTS; n++) {
        const urls = listingPageUrls(pb, n);
        // n=1 is the base itself; n>1 tries each scheme variant, keeping the first
        // that returns 200 with new lots.
        let added = false;
        for (const u of urls) {
          const resp = await get(u);
          if (!resp || resp.status !== 200 || !resp.body) continue;
          const before = lots.length;
          addLots(resp.body);
          if (lots.length > before) {
            added = true;
            break;
          }
        }
        // Stop this base's pagination once a page yields no new lots.
        if (!added) break;
        if (lots.length >= MAX_LOTS) break;
      }
      if (lots.length >= MAX_LOTS) break;
    }

    const items: FlatSourcePage["items"] = [];
    await mapWithConcurrency(lots, CONCURRENCY, async (l) => {
      const lot = await this.buildLot(l);
      if (!lot) return;
      items.push({ auction: mapAuction(lot, this.cfg), item: mapItem(lot, this.cfg), bids: [] });
    });
    return { items, currentPage: 1, totalPages: 1, totalEntries: items.length };
  }
}
