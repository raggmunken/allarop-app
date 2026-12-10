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
const MAX_LOTS = Number(process.env.GENERIC_MAX_LOTS ?? 40);
const CONCURRENCY = Number(process.env.GENERIC_CONCURRENCY ?? 4);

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

async function get(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
    if (!res.ok) return null;
    return await res.text();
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

  constructor(cfg: GenericHouseConfig) {
    this.cfg = cfg;
    this.house = cfg.key;
  }

  async fetchPage(_opts: { ended?: boolean; page?: number; perPage?: number } = {}): Promise<FlatSourcePage> {
    const base = baseOf(this.cfg.baseUrl);
    const home = await get(base + "/");
    const links = home ? extractLots(home, base) : [];
    const items: FlatSourcePage["items"] = [];
    await mapWithConcurrency(links, CONCURRENCY, async (l) => {
      const html = await get(l.url);
      if (!html) return;
      const ld = parseJsonLd(html);
      const h = parseHtml(html);
      const lot: GenLot = {
        id: l.id,
        url: l.url,
        title: ld?.title || l.id,
        price: ld?.price ?? h.price,
        endsAt: ld?.endsAt ?? h.endsAt,
        currency: ld?.currency ?? "SEK",
        images: ld?.images ?? [],
        raw: ld?.raw ?? null,
      };
      // Only keep lots that carry at least a price or an end time.
      if (lot.price == null && lot.endsAt == null) return;
      items.push({ auction: mapAuction(lot, this.cfg), item: mapItem(lot, this.cfg), bids: [] });
    });
    return { items, currentPage: 1, totalPages: 1, totalEntries: items.length };
  }
}
