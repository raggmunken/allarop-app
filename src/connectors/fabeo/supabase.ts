/**
 * Fabeo (fabeo.se) byggde om sajten 2026 till en React-app på Supabase. WooCommerce-
 * Store-API:t (wp-json) svarar nu med startsidans HTML, så den gamla FabeoConnector
 * hittar inget. Den publika vyn `public_auctions` är det sajten själv läser för
 * anonyma besökare; vi läser samma vy med sajtens publika (anon) nyckel, som hämtas
 * ur sajtens egen JS-bundle vid start.
 *
 * externalId: "WP-80146" (migrerade WooCommerce-objekt) → "80146" så historiken möter
 * gamla rader; nya objektnummer används som de är.
 */

import { FlatSource, FlatSourcePage, NormalizedAuction, NormalizedItem, NormalizedMedia, RawPayload } from "../types.ts";

export const HOUSE = "fabeo";
const ORIGIN = "https://fabeo.se";
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

export interface FabeoAuctionRow {
  id: string;
  object_number: string | null;
  title: string | null;
  description: string | null;
  category: string | null;
  location: string | null;
  image_url: string | null;
  image_urls: string[] | null;
  starting_price: number | null;
  current_bid: number | null;
  bid_count: number | null;
  reserve_price_met: boolean | null;
  has_reserve_price: boolean | null;
  status: string | null;
  end_date: string | null;
  created_at: string | null;
  slagavgift: number | null;
  vat_exempt: boolean | null;
  legacy_slug: string | null;
}

interface SupabaseConfig { url: string; key: string }

/** Supabase-URL + publik anon-nyckel ur sajtens JS-bundle (byts vid omdeploy). */
async function discoverConfig(): Promise<SupabaseConfig> {
  const html = await (await fetch(`${ORIGIN}/`, { headers: { "User-Agent": UA } })).text();
  const bundle = /src="(\/assets\/index-[^"]+\.js)"/.exec(html)?.[1];
  if (!bundle) throw new Error("Fabeo: hittar ingen app-bundle");
  const js = await (await fetch(`${ORIGIN}${bundle}`, { headers: { "User-Agent": UA } })).text();
  const url = /https:\/\/[a-z0-9]+\.supabase\.co/.exec(js)?.[0];
  const key = /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|sb_publishable_[A-Za-z0-9_-]+/.exec(js)?.[0];
  if (!url || !key) throw new Error("Fabeo: hittar inte Supabase-konfigurationen i bundlen");
  return { url, key };
}

export function fabeoExternalId(r: FabeoAuctionRow): string {
  const n = r.object_number ?? r.id;
  return /^WP-\d+$/.test(n) ? n.slice(3) : n;
}

function mapMedia(r: FabeoAuctionRow): NormalizedMedia[] {
  const urls = [...(r.image_urls ?? []), ...(r.image_url ? [r.image_url] : [])];
  return [...new Set(urls)].map((url, i) => ({ kind: "image", url, sort: i + 1 }));
}

export function mapFabeoAuction(r: FabeoAuctionRow): NormalizedAuction {
  const id = fabeoExternalId(r);
  return { house: HOUSE, externalId: id, title: r.title ?? `Fabeo ${id}`, description: null, sourceUrl: fabeoUrl(r) };
}

function fabeoUrl(r: FabeoAuctionRow): string {
  return r.object_number ? `${ORIGIN}/auktion/${encodeURIComponent(r.object_number)}` : `${ORIGIN}/auktioner`;
}

function stripHtml(s: string | null): string | null {
  if (!s) return null;
  const t = s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&")
    .replace(/&nbsp;/g, " ").replace(/\r/g, "").trim();
  return t || null;
}

export function mapFabeoItem(r: FabeoAuctionRow, now = new Date()): NormalizedItem {
  const id = fabeoExternalId(r);
  const endsAt = r.end_date ? new Date(r.end_date).toISOString() : null;
  const live = r.status === "active" && (endsAt == null || new Date(endsAt).getTime() > now.getTime());
  const bid = r.current_bid && r.current_bid > 0 ? Number(r.current_bid) : null;
  return {
    house: HOUSE,
    externalId: id,
    partExternalId: id,
    auctionExternalId: id,
    title: r.title ?? "",
    description: stripHtml(r.description),
    location: r.location ?? null,
    status: live ? "active" : "ended",
    endsAt,
    minBid: r.starting_price ?? null,
    currentBid: bid,
    bidCount: r.bid_count ?? 0,
    reserveStatus: r.has_reserve_price ? (r.reserve_price_met ? "met" : "not_met") : null,
    feeValue: r.slagavgift ?? null, // fast slagavgift i kr per objekt
    vatRate: r.vat_exempt ? 0 : 25,
    currency: "SEK",
    seller: "Fabeo",
    listedAt: r.created_at ? new Date(r.created_at).toISOString() : null,
    media: mapMedia(r),
    sourceUrl: fabeoUrl(r),
    raw: { supabase: r } as unknown as RawPayload,
  };
}

export class FabeoSupabaseConnector implements FlatSource {
  readonly house = HOUSE;
  readonly hasEndedArchive = true;
  private config: Promise<SupabaseConfig> | null = null;

  private async get(path: string): Promise<{ rows: FabeoAuctionRow[]; total: number }> {
    this.config ??= discoverConfig();
    const { url, key } = await this.config;
    const res = await fetch(`${url}/rest/v1/${path}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: "count=exact", "User-Agent": UA },
    });
    if (res.status === 401 || res.status === 403) this.config = null; // nyckeln roterad → hämta om nästa gång
    if (!res.ok) throw new Error(`Fabeo Supabase HTTP ${res.status}`);
    const total = Number(/\/(\d+)$/.exec(res.headers.get("content-range") ?? "")?.[1] ?? 0);
    return { rows: (await res.json()) as FabeoAuctionRow[], total };
  }

  async fetchPage(opts: { ended?: boolean; page?: number; perPage?: number } = {}): Promise<FlatSourcePage> {
    const perPage = Math.min(opts.perPage ?? 100, 500);
    const page = Math.max(opts.page ?? 1, 1);
    const status = opts.ended ? "neq.active" : "eq.active";
    const order = opts.ended ? "end_date.desc" : "end_date.asc";
    const { rows, total } = await this.get(
      `public_auctions?select=*&status=${status}&order=${order}&limit=${perPage}&offset=${(page - 1) * perPage}`,
    );
    return {
      items: rows.map((r) => ({ auction: mapFabeoAuction(r), item: mapFabeoItem(r), bids: [] })),
      currentPage: page,
      totalPages: Math.max(1, Math.ceil(total / perPage)),
      totalEntries: total,
    };
  }
}
