/**
 * AuctionetHouseConnector – ett Auctionet-medlemshus som ett eget alla-rop-hus.
 * Hämtar husets aktiva (och avslutade) objekt via Auctionets öppna items-API
 * filtrerat på husets company_id, mappar och lagrar som huset `cfg.key`.
 * Samma mönster som MetropolAuctionetConnector men parameteriserat.
 */

import { FlatSource, FlatSourcePage } from "../types.ts";
import { AuctionetClient } from "./client.ts";
import { mapAuction, mapBid, mapItem } from "./map.ts";
import { AuctionetHouse } from "./houses.ts";

export class AuctionetHouseConnector implements FlatSource {
  readonly house: string;
  readonly hasEndedArchive = true;
  readonly endingSortedFirst = true;
  private readonly client = new AuctionetClient();
  private readonly cfg: AuctionetHouse;

  constructor(cfg: AuctionetHouse) {
    this.cfg = cfg;
    this.house = cfg.key;
  }

  async fetchPage(opts: {
    ended?: boolean;
    page?: number;
    perPage?: number;
    companyId?: number;
    shard?: string;
  } = {}): Promise<FlatSourcePage> {
    const ended = opts.ended ?? false;
    const page = await this.client.fetchItems({
      ended,
      page: opts.page,
      perPage: opts.perPage,
      companyId: this.cfg.companyId,
    });
    return {
      items: page.items.map((it) => ({
        auction: { ...mapAuction(it), house: this.house },
        item: { ...mapItem(it, ended), house: this.house },
        bids: (it.bids ?? []).map((b) => ({ ...mapBid(b, it.id), house: this.house })),
      })),
      currentPage: page.currentPage,
      totalPages: page.totalPages,
      totalEntries: page.totalEntries,
    };
  }
}
