/**
 * KVD (Kvarndammen AB, bilauktioner) — client for the public JSON API.
 *
 * Reverse-engineered from the production SPA bundle (window.ORCHESTRATION_BASE_URL
 * = https://api.kvd.se, ORCHESTRATION_VERSION = v1) 2026-12. The search endpoint is
 * unauthenticated and WAF-free:
 *
 *   GET https://api.kvd.se/v1/auction/search?limit=<1..50>&offset=<n>
 *   → { auctions: KvdAuction[], hits: number, total: number, vehicleTypeHits, carGuideAuctions }
 *
 * `limit` is capped at 50 (server rejects >50 with a 400). The default (no filter)
 * returns ALL active auctions — OPEN, PREPARING and SCHEDULING — newest first, so a
 * single paginated sweep reaches the whole live catalogue (~1 000). Each auction
 * carries its full `processObject` (brand/model/year/mileage/fuel/plate/color),
 * `winningBid`, `soldFor`, `activeAuction` (live countdown + reservation status) and
 * `previewImages` — enough to build a complete listing with no per-object calls.
 */

const API_BASE = process.env.KVD_API_BASE ?? "https://api.kvd.se/v1";
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

export interface KvdFuel {
  fuelCode?: string | null;
  enginePowerHp?: number | null;
  enginePower?: number | null;
}

export interface KvdBaseObject {
  id?: string | null;
  brand?: string | null;
  familyName?: string | null;
  modelName?: string | null;
  year?: string | null;
  body?: string | null;
  registrationPlate?: string | null;
  registrationCountry?: string | null;
  odometerReading?: number | null;
  odometerUnit?: string | null;
  exteriorColor?: string | null;
  gearbox?: string | null;
  fuels?: KvdFuel[] | null;
  salesFlow?: string | null;
}

export interface KvdProcessObject {
  id?: string | null;
  brand?: string | null;
  familyName?: string | null;
  modelName?: string | null;
  title?: string | null;
  objectType?: string | null;
  isFixedPrice?: boolean | null;
  buyNowAmount?: number | null;
  baseObject?: KvdBaseObject | null;
  locationInfo?: { address?: string | null; city?: string | null; country?: string | null } | null;
}

export interface KvdActiveAuction {
  auctionId?: string | null;
  preliminaryCloseAt?: string | null;
  closed?: boolean | null;
  reservationPriceReached?: boolean | null;
  countdownInProgress?: boolean | null;
  buyNowAvailable?: boolean | null;
  /** Highest (current) bid — an object {amount, createdAt, type, id, bidderAlias}, not a bare number. */
  highestBid?: KvdBid | null;
  /** Full bid history (populated in the search response). */
  bids?: KvdBid[] | null;
}

export interface KvdBid {
  id?: number | string | null;
  amount?: number | null;
  createdAt?: string | null;
  type?: string | null; // "NORMAL" | "AUTO" | ...
  auctionId?: number | string | null;
  bidderAlias?: string | null;
  bidderName?: string | null;
}

export interface KvdAuction {
  id: string;
  auctionType?: string | null;
  currency?: string | null;
  state?: string | null;
  slug?: string | null;
  auctionUrl?: string | null;
  publishedAt?: string | null;
  createdAt?: string | null;
  openedAt?: string | null;
  readyForAuctionAt?: string | null;
  closedAt?: string | null;
  countdownDuration?: number | null; // seconds of the live countdown window
  countdownStartAt?: string | null;
  startBid?: number | null;
  minBidRaise?: number | null;
  maxBidRaise?: number | null;
  buyNow?: boolean | null;
  buyNowAmount?: number | null;
  buyNowUntil?: string | null;
  preliminaryPrice?: number | null;
  maxAllowedBid?: number | null;
  isReserved?: boolean | null;
  winningBid?: KvdBid | null;
  soldFor?: number | null;
  sellMethod?: string | null;
  biddingFee?: number | string | null;
  mediationFee?: number | null;
  processObjectId?: string | null;
  processObject?: KvdProcessObject | null;
  activeAuction?: KvdActiveAuction | null;
  previewImages?: { uri?: string | null; storageUri?: string | null }[] | null;
  previewImage?: string | null;
}

export interface KvdSearchResponse {
  auctions: KvdAuction[];
  hits: number;
  total: number;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      Origin: "https://www.kvd.se",
      Referer: "https://www.kvd.se/",
    },
  });
  if (!res.ok) throw new Error(`KVD API ${res.status} for ${url}`);
  return (await res.json()) as T;
}

/** One page of active auctions (newest first). `offset` is a 0-based item offset. */
export async function fetchAuctionPage(
  offset: number,
  limit = 50,
): Promise<KvdSearchResponse> {
  const clamped = Math.max(1, Math.min(50, Math.floor(limit)));
  const url = `${API_BASE}/auction/search?limit=${clamped}&offset=${Math.max(0, Math.floor(offset))}`;
  return getJson<KvdSearchResponse>(url);
}

/** All active auctions, following offset pagination to the end. */
export async function fetchAllAuctions(
  onProgress?: (fetched: number, total: number) => void,
): Promise<KvdAuction[]> {
  const out: KvdAuction[] = [];
  let total = Infinity;
  let offset = 0;
  for (;;) {
    const page = await fetchAuctionPage(offset, 50);
    total = page.total ?? page.hits ?? total;
    out.push(...page.auctions);
    onProgress?.(out.length, total);
    if (page.auctions.length === 0 || out.length >= total) break;
    offset += 50;
  }
  return out;
}
