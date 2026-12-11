/**
 * Normalisering: KVD-auktion (ur /auction/search) → projektets domäntyper.
 *
 * KVD är objekt-centrerat (FlatSource): varje "auktion" i sökresultatet är i
 * praktiken ETT fordon (processObject) med sina egna bud + sluttid. Vi sätter
 * partExternalId = auctionExternalId = item.externalId (inga separata parts).
 *
 * Prislogik (verifierad mot live-API 2026-12):
 *   - minBid      = startBid (utropspris).
 *   - currentBid  = winningBid (objekt eller number) > 0, else highestBid, else null.
 *   - buyNow      = buyNowAmount (köp direkt) — sparas i raw; inte currentBid.
 *   - endsAt      = activeAuction.preliminaryCloseAt (kan förlängas av countdown).
 *   - reserveStatus = activeAuction.reservationPriceReached (isReserved = har reserv).
 */

import { NormalizedAuction, NormalizedBid, NormalizedItem, NormalizedMedia, RawPayload } from "../types.ts";
import { KvdAuction } from "./client.ts";

export const HOUSE = "kvd";
const SITE = "https://www.kvd.se";

const num = (v: unknown): number | null => {
  if (v == null) return null;
  const n = typeof v === "string" ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : null;
};

function title(a: KvdAuction): string {
  const po = a.processObject;
  const parts = [po?.brand ?? po?.baseObject?.brand, po?.familyName ?? po?.baseObject?.familyName, po?.modelName ?? po?.baseObject?.modelName, po?.baseObject?.year]
    .filter(Boolean)
    .map(String);
  return parts.join(" ").trim() || a.slug?.replace(/-\d+$/, "").replace(/-/g, " ") || `KVD ${a.id}`;
}

function sourceUrl(a: KvdAuction): string {
  return a.auctionUrl ?? `${SITE}/auktioner/${a.slug ?? a.id}`;
}

function media(a: KvdAuction): NormalizedMedia[] {
  const urls: string[] = [];
  for (const img of a.previewImages ?? []) {
    const u = img?.uri ?? img?.storageUri;
    if (u) urls.push(u);
  }
  if (a.previewImage && !urls.includes(a.previewImage)) urls.unshift(a.previewImage);
  return urls.map((url, i) => ({ kind: "image" as const, url, sort: i + 1 }));
}

export function mapAuction(a: KvdAuction): NormalizedAuction {
  return {
    house: HOUSE,
    externalId: String(a.id),
    title: title(a),
    description: null,
    sourceUrl: sourceUrl(a),
  };
}

function endsAt(a: KvdAuction): string | null {
  const aa = a.activeAuction;
  return aa?.preliminaryCloseAt ?? a.closedAt ?? null;
}

function currentBid(a: KvdAuction): number | null {
  const n = num(a.winningBid?.amount) ?? num(a.activeAuction?.highestBid?.amount);
  return n != null && n > 0 ? n : null;
}

function status(a: KvdAuction, now: Date): "active" | "ended" {
  if (a.closedAt && new Date(a.closedAt).getTime() <= now.getTime()) return "ended";
  if (a.activeAuction?.closed) return "ended";
  return "active";
}

function reserveStatus(a: KvdAuction): "met" | "not_met" | "none" | null {
  const aa = a.activeAuction;
  if (aa?.reservationPriceReached == null) return null;
  if (aa.reservationPriceReached) return "met";
  return a.isReserved ? "not_met" : "none";
}

export function mapBids(a: KvdAuction): NormalizedBid[] {
  const list = a.activeAuction?.bids ?? [];
  return list
    .map((b) => {
      const value = num(b.amount) ?? 0;
      return {
        house: HOUSE,
        externalId: String(b.id ?? `${a.id}-${b.createdAt ?? "bid"}-${value}`),
        itemExternalId: String(a.id),
        value,
        type: b.type ?? "normal",
        createdAt: b.createdAt ?? new Date().toISOString(),
        bidderName: b.bidderAlias ?? b.bidderName ?? null,
        raw: b as RawPayload,
      };
    })
    .filter((b) => b.value > 0);
}

export function mapItem(a: KvdAuction, now = new Date()): NormalizedItem {
  const po = a.processObject;
  const bo = po?.baseObject;
  const fuel = bo?.fuels?.[0];
  const description = [
    bo?.year && `År ${bo.year}`,
    bo?.odometerReading != null && `${Math.round(bo.odometerReading).toLocaleString("sv-SE")} ${bo.odometerUnit ?? "km"}`,
    fuel?.fuelCode && fuel.enginePowerHp ? `Bränsle ${fuel.fuelCode}, ${fuel.enginePowerHp} hk` : null,
    bo?.registrationPlate && `Registreringsnummer ${bo.registrationPlate}`,
    bo?.exteriorColor && `Färg ${bo.exteriorColor}`,
    bo?.body && `Kaross ${bo.body}`,
    a.buyNowAmount != null && `Köp direkt ${Math.round(a.buyNowAmount).toLocaleString("sv-SE")} kr`,
  ]
    .filter(Boolean)
    .join(". ");

  const location = [po?.locationInfo?.city, po?.locationInfo?.address].filter(Boolean).join(", ") || null;

  return {
    house: HOUSE,
    externalId: String(a.id),
    partExternalId: String(a.id),
    auctionExternalId: String(a.id),
    title: title(a),
    description: description || null,
    location,
    status: status(a, now),
    endsAt: endsAt(a),
    minBid: num(a.startBid),
    currentBid: currentBid(a),
    bidCount: a.activeAuction?.bids?.length || null,
    reserveStatus: reserveStatus(a),
    reservePrice: null,
    feeValue: null,
    vatRate: null,
    currency: a.currency ?? "SEK",
    seller: "KVD",
    listedAt: a.publishedAt ?? a.createdAt ?? null,
    media: media(a),
    sourceUrl: sourceUrl(a),
    leaderId: a.activeAuction?.highestBid?.id != null ? String(a.activeAuction.highestBid.id) : null,
    leaderName: a.activeAuction?.highestBid?.bidderAlias ?? null,
    raw: a as unknown as RawPayload,
  };
}
