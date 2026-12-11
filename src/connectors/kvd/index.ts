/**
 * KvdConnector — FlatSource för KVD (Kvarndammen AB, bilauktioner).
 *
 * KVD har ett publikt JSON-API (api.kvd.se/v1/auction/search) som returnerar ALLT
 * som är aktivt (OPEN + PREPARING + SCHEDULING, ~1 000 fordon) med full fordon-
 * detalj, bud och sluttid — utan auth och utan WAF. Det ersätter den gamla
 * generic-HTML-scrapern som bara hittade en länk på startsidan.
 *
 * Paginering: sök-API:t tar max limit=50 och 0-baserad offset. Vi översätter
 * 1-baserade `page` till offset = (page-1)*50, så sweepFlatActive's page-loop
 * (page 1,2,3… until totalPages) reaches the whole catalogue. No shards (no tak).
 */

import { FlatSource, FlatSourcePage, NormalizedBid, NormalizedItem } from "../types.ts";
import { fetchAuctionPage, KvdAuction } from "./client.ts";
import { HOUSE, mapAuction, mapItem, mapBids } from "./map.ts";

export { HOUSE } from "./map.ts";

const PER_PAGE = 50; // server-capped

export class KvdConnector implements FlatSource {
  readonly house = HOUSE;
  readonly hasEndedArchive = false; // search only returns active auctions
  readonly endingSortedFirst = false; // newest-first; hot-poll via fetchItem

  async fetchPage(opts: { ended?: boolean; page?: number; perPage?: number } = {}): Promise<FlatSourcePage> {
    if (opts.ended) {
      return { items: [], currentPage: 1, totalPages: 1, totalEntries: 0 };
    }
    const page = Math.max(1, Math.floor(opts.page ?? 1));
    // KVD caps at 50/request, but the scheduler asks for perPage (e.g. 200). Combine
    // consecutive 50-subpages so one fetchPage returns a full scheduler page and the
    // page/totalPages contract stays consistent with the requested perPage.
    const perPage = Math.max(1, Math.floor(opts.perPage ?? 50));
    const subPages = Math.max(1, Math.ceil(perPage / PER_PAGE));
    const baseOffset = (page - 1) * perPage;

    const auctions: KvdAuction[] = [];
    let totalEntries = 0;
    for (let s = 0; s < subPages; s++) {
      const res = await fetchAuctionPage(baseOffset + s * PER_PAGE, PER_PAGE);
      totalEntries = res.total ?? res.hits ?? totalEntries;
      auctions.push(...res.auctions);
      if (res.auctions.length < PER_PAGE) break; // last subpage
    }

    return {
      items: auctions.map((a) => ({ auction: mapAuction(a), item: mapItem(a), bids: mapBids(a) })),
      currentPage: page,
      totalPages: Math.max(1, Math.ceil(totalEntries / perPage)),
      totalEntries,
    };
  }

  /** Färskt läge för ETT fordon (hett-poll): re-fetch the page containing it. */
  async fetchItem(externalId: string): Promise<{ item: NormalizedItem; bids: NormalizedBid[] } | null> {
    const id = Number(externalId);
    if (!Number.isFinite(id)) return null;
    // Newest-first: the object is on an early page. Scan up to 4 pages (200 objs).
    for (let page = 1; page <= 4; page++) {
      const res = await fetchAuctionPage((page - 1) * PER_PAGE, PER_PAGE);
      const a = res.auctions.find((x) => x.id === externalId);
      if (a) {
        return { item: mapItem(a), bids: mapBids(a) };
      }
      if (res.auctions.length < PER_PAGE) break;
    }
    return null;
  }
}
