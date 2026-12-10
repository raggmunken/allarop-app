/**
 * Metropol Auktioner – budgivningen ligger sedan hösten 2026 på Auctionets plattform
 * (auctions.metropol.se, Auctionet company_id 780). Den gamla katalogen
 * (/sv-SE/auktioner/categories/<kat>/product-cards.html) är en statisk rest från 2026-08.
 *
 * Hämtas via Auctionets öppna items-API filtrerat på company_id, men lagras som eget
 * hus "metropol" så att Auctionet-källan kan vara avstängd/dold separat.
 */

import { FlatSource, FlatSourcePage } from "../types.ts";
import { AuctionetClient } from "../auctionet/client.ts";
import { mapAuction, mapBid, mapItem } from "../auctionet/map.ts";

export const HOUSE = "metropol";
export const METROPOL_AUCTIONET_COMPANY_ID = 780;

export class MetropolAuctionetConnector implements FlatSource {
  readonly house = HOUSE;
  readonly hasEndedArchive = true;
  readonly endingSortedFirst = true;
  private readonly client = new AuctionetClient();

  async fetchPage(opts: {
    ended?: boolean;
    page?: number;
    perPage?: number;
    companyId?: number;
    shard?: string;
  } = {}): Promise<FlatSourcePage> {
    const ended = opts.ended ?? false;
    const page = await this.client.fetchItems({
      ended: opts.ended,
      page: opts.page,
      perPage: opts.perPage,
      companyId: METROPOL_AUCTIONET_COMPANY_ID,
    });
    return {
      items: page.items.map((it) => ({
        auction: { ...mapAuction(it), house: HOUSE },
        item: { ...mapItem(it, ended), house: HOUSE },
        bids: (it.bids ?? []).map((b) => ({ ...mapBid(b, it.id), house: HOUSE })),
      })),
      currentPage: page.currentPage,
      totalPages: page.totalPages,
      totalEntries: page.totalEntries,
    };
  }
}
