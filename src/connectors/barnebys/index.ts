/**
 * BarnebysConnector - FlatSource, config-driven för Barnebys/Skeleton-plattformen
 * (ett objekt per hus ur BARNEBYS_HOUSES). SSR-Next.js: hemsidan länkar alla
 * /{locale}/inventories/{slug}_{id}; varje objektsida bär JSON-LD Product med
 * offers.price + offers.priceValidUntil + image[]. Plain HTTP. Avslutade objekt
 * backfills inte (hasEndedArchive=false) — bara aktiva/kommande hämtas.
 */

import {
  FlatSource,
  FlatSourcePage,
  NormalizedAuction,
  NormalizedItem,
  NormalizedMedia,
  RawPayload,
} from "../types.ts";
import { BarnebysHouseConfig } from "./houses.ts";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const MAX_LOTS = Number(process.env.BARNEBYS_MAX_LOTS ?? 60);
const CONCURRENCY = Number(process.env.BARNEBYS_CONCURRENCY ?? 5);

interface BnLot {
  id: string;
  url: string;
  title: string;
  price: number | null;
  priceValidUntil: string | null;
  currency: string | null;
  images: string[];
  minBid: number | null;
  estimateLow: number | null;
  estimateHigh: number | null;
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

function baseOf(url: string): string {
  const m = url.match(/^(https?:\/\/[^/]+)/);
  return m && m[1] ? m[1] : url;
}

/**
 * Hitta alla objektlänkar ur en sida. Skeleton-hus länkar lotter som
 * /{locale}/inventories/{slug}_{id} (platt katalog) eller /{locale}/auctions/{aucId}/
 * {slug}_{lotId} (per auktion) — båda slutar på _{id}. Matcha båda.
 */
function extractLots(html: string, base: string): { id: string; url: string }[] {
  const out: { id: string; url: string }[] = [];
  const seen = new Set<string>();
  const re = /href="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const href = m[1];
    if (!href) continue;
    const clean = (href.split("?")[0] ?? "").split("#")[0] ?? "";
    if (!/(inventories\/|auctions\/\d+\/)[^"]*_\d{3,}$/.test(clean)) continue;
    const idm = clean.match(/_(\d{3,})$/);
    if (!idm || !idm[1]) continue;
    const id = idm[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const url = href.startsWith("http") ? href : base + (href.startsWith("/") ? "" : "/") + href;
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

/** Parsa JSON-LD Product ur en objektsida. */
function parseLot(html: string, url: string): BnLot | null {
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
  const prod = flat.find((b) => b && b["@type"] === "Product");
  if (!prod) return null;
  const offers = (prod.offers as Record<string, unknown> | undefined) ?? {};
  const img = prod.image;
  const images = (Array.isArray(img) ? img : img ? [img] : []) as string[];
  const grab = (key: string): number | null => {
    const mm = html.match(new RegExp('"' + key + '"\\s*:\\s*([0-9]+)'));
    return mm && mm[1] ? Number(mm[1]) : null;
  };
  return {
    id: String(prod.sku ?? prod.name ?? ""),
    url,
    title: String(prod.name ?? ""),
    price: firstNum(offers.price),
    priceValidUntil: (offers.priceValidUntil as string | null | undefined) ?? null,
    currency: (offers.priceCurrency as string | null | undefined) ?? "SEK",
    images,
    minBid: grab("minBid"),
    estimateLow: grab("estimateLow"),
    estimateHigh: grab("estimateHigh"),
    raw: prod,
  };
}

function mapMedia(lot: BnLot): NormalizedMedia[] {
  return lot.images.map((u, i) => ({ kind: "image", url: u, sort: i + 1 }));
}

function mapAuction(lot: BnLot, cfg: BarnebysHouseConfig): NormalizedAuction {
  return {
    house: cfg.key,
    externalId: lot.id,
    title: lot.title || cfg.name,
    sourceUrl: lot.url,
  };
}

function mapItem(lot: BnLot, cfg: BarnebysHouseConfig, now = new Date()): NormalizedItem {
  const ended =
    lot.priceValidUntil != null && new Date(lot.priceValidUntil).getTime() <= now.getTime();
  return {
    house: cfg.key,
    externalId: lot.id,
    partExternalId: lot.id,
    auctionExternalId: lot.id,
    title: lot.title,
    status: ended ? "ended" : "active",
    endsAt: lot.priceValidUntil,
    minBid: lot.minBid,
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

export class BarnebysConnector implements FlatSource {
  readonly house: string;
  readonly hasEndedArchive = false;
  private readonly cfg: BarnebysHouseConfig;

  constructor(cfg: BarnebysHouseConfig) {
    this.cfg = cfg;
    this.house = cfg.key;
  }

  /** Hitta /{locale}/auctions/{id} länkar (auktions-sidor) ur en sida. */
  private auctionLinks(html: string, base: string): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const re = /href="([^"]*\/auctions\/\d+[^"]*)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html))) {
      const href = m[1];
      if (!href) continue;
      const url = href.startsWith("http") ? href : base + (href.startsWith("/") ? "" : "/") + href;
      if (!seen.has(url)) {
        seen.add(url);
        out.push(url);
      }
      if (out.length >= 8) break;
    }
    return out;
  }

  async fetchPage(_opts: { ended?: boolean; page?: number; perPage?: number } = {}): Promise<FlatSourcePage> {
    const base = baseOf(this.cfg.baseUrl);
    const home = await get(base + "/" + this.cfg.locale + "/");
    let lots = home ? extractLots(home, base) : [];
    // Fallback: lots nested under /auctions/{id} (per-auktion layout) → hämta
    // auktionssidorna och samla lotter därifrån.
    if (lots.length === 0 && home) {
      const seen = new Set<string>();
      for (const aucUrl of this.auctionLinks(home, base)) {
        const aucHtml = await get(aucUrl);
        if (!aucHtml) continue;
        for (const l of extractLots(aucHtml, base)) {
          if (!seen.has(l.id)) {
            seen.add(l.id);
            lots.push(l);
          }
        }
        if (lots.length >= MAX_LOTS) break;
      }
      lots = lots.slice(0, MAX_LOTS);
    }
    const items: FlatSourcePage["items"] = [];
    await mapWithConcurrency(lots, CONCURRENCY, async (l) => {
      const html = await get(l.url);
      if (!html) return;
      const lot = parseLot(html, l.url);
      if (!lot) return;
      items.push({ auction: mapAuction(lot, this.cfg), item: mapItem(lot, this.cfg), bids: [] });
    });
    return { items, currentPage: 1, totalPages: 1, totalEntries: items.length };
  }
}
