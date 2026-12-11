/**
 * Enkelt källregister för auktionshus: key → visningsnamn + domän.
 *
 * Alla hus (dedikerade + konfigurerade: Auctionet-medlemmar, Barnebys/Skeleton,
 * GAK-plattformen, Bidflow, generic/long-tail) samlas här så namn och domän är
 * identiska i SPA, SSR/SEO, admin-API och DB. Utan detta fällde klienterna tillbaka
 * på "versalisera nyckeln" (Halmstads-auktionskammare) för alla konfigurerade hus.
 *
 * cleanHouseName() är den ENA platsen som rensar juridiska suffix (AB, &amp;,
 * ändpunkter …) så huset aldrig visas som "KVD AB" / "Philea, AB".
 */
import { AUCTIONET_HOUSES } from "../connectors/auctionet/houses.ts";
import { GENERIC_HOUSES } from "../connectors/generic/houses.ts";
import { BARNEBYS_HOUSES } from "../connectors/barnebys/houses.ts";
import { GAK_HOUSES } from "../connectors/gak/houses.ts";
import { BIDFLOW_HOUSES } from "../connectors/bidflow/houses.ts";

/**
 * Rensa ett husnamn för visning: HTML-entiteter → tecken, strumpa ett avslutande
 * juridiskt suffix (AB/aktiebolag/Co …, eventuellt efter ett comma) och rensa
 * ändpunkter. "Philea, AB" → "Philea", "Crafoord Auktioner AB" → "Crafoord Auktioner",
 * "Auktionshuset Kolonn AB." → "Auktionshuset Kolonn". Endast SUFFIX påverkas —
 * "SBA Svenska Bilauktioner" behåller sitt "SBA".
 */
export function cleanHouseName(raw: string): string {
  const orig = (raw ?? "").trim();
  let s = orig.replace(/&amp;/g, "&").trim();
  s = s.replace(/\s*,?\s*(AB|Ab|ab|Aktiebolag|Aktiebolaget|aktiebolag|Ltd|SAS|SA)\.?\s*$/i, "");
  s = s.replace(/\s*&\s*Co\.?\s*$/i, ""); // "… & Co" / "… &amp; Co"
  s = s.replace(/[\s,]+$/, ""); // avslutande komma/mellanslag
  s = s.replace(/\s{2,}/g, " ").trim();
  return s.length ? s : orig;
}

export interface HouseEntry {
  key: string;
  name: string;
  domain?: string;
}

/** Dedikerade hus (ett connector per hus) — samma nycklar som frontendens HOUSE_LABELS. */
const DEDICATED: HouseEntry[] = [
  { key: "tovek", name: "Tovek", domain: "tovek.se" },
  { key: "auctionet", name: "Auctionet", domain: "auctionet.com" },
  { key: "riksauktioner", name: "Riksauktioner", domain: "riksauktioner.se" },
  { key: "fabeo", name: "Fabeo", domain: "fabeo.se" },
  { key: "bukowskis", name: "Bukowskis", domain: "bukowskis.com" },
  { key: "bna", name: "BNA", domain: "bna.nu" },
  { key: "kvd", name: "KVD", domain: "kvd.se" },
  { key: "klaravik", name: "Klaravik", domain: "klaravik.se" },
  { key: "blinto", name: "Blinto", domain: "blinto.se" },
  { key: "psauction", name: "PS Auction", domain: "psauction.se" },
  { key: "retrade", name: "Retrade", domain: "retrade.eu" },
  { key: "netauktion", name: "Netauktion", domain: "netauktion.se" },
  { key: "kronofogden", name: "Kronofogden", domain: "kronofogden.se" },
  { key: "junora", name: "Junora", domain: "junora.se" },
  { key: "sajab", name: "Sajab", domain: "sajab.se" },
  { key: "effecta", name: "Auktionsbyrån Effecta", domain: "effecta.se" },
  { key: "effectamaskin", name: "Effecta Maskin", domain: "effectamaskin.se" },
  { key: "haraldssons", name: "Haraldssons Auktioner", domain: "haraldssons.se" },
  { key: "frivio", name: "Frivio", domain: "frivio.se" },
  { key: "siko", name: "Sikö Auktioner", domain: "sikoauktioner.se" },
  { key: "upplands", name: "Upplands Auktionsverk", domain: "upplandsauktionsverk.se" },
  { key: "gak", name: "Göteborgs Auktionskammare", domain: "goteborgsauktionskammare.se" },
  { key: "auktionskammaren", name: "Auktionskammaren", domain: "auktionskammaren.se" },
  { key: "metropol", name: "Metropol Auktioner", domain: "metropol.se" },
  { key: "pantbanken", name: "Pantbanken Sverige", domain: "pantbanken.se" },
  { key: "budi", name: "Budi Auktioner", domain: "budi.se" },
  { key: "vaxxa", name: "Vaxxa", domain: "vaxxa.se" },
  { key: "auktiona", name: "Auktiona", domain: "auktiona.se" },
  { key: "tradera", name: "Tradera", domain: "tradera.com" },
];

/** Alla hus från alla konfigurerade källor, i registreringsordning. */
const CONFIG_DRIVEN: HouseEntry[] = [
  ...AUCTIONET_HOUSES.map((h) => ({ key: h.key, name: h.name, domain: h.domain })),
  ...BARNEBYS_HOUSES.map((h) => ({ key: h.key, name: h.name, domain: h.domain })),
  ...GAK_HOUSES.map((h) => ({ key: h.house, name: h.name, domain: h.domain })),
  ...BIDFLOW_HOUSES.map((h) => ({ key: h.house, name: h.name, domain: h.domain })),
  ...GENERIC_HOUSES.map((h) => ({ key: h.key, name: h.name, domain: h.domain })),
];

const ALL = [...DEDICATED, ...CONFIG_DRIVEN];
const BY_KEY = new Map<string, HouseEntry>();
for (const h of ALL) if (!BY_KEY.has(h.key)) BY_KEY.set(h.key, h);

/** key → visningsnamn (rensad). Tomt för okänd nyckel. */
export const HOUSE_NAMES: Record<string, string> = Object.fromEntries(
  [...BY_KEY.values()].map((h) => [h.key, cleanHouseName(h.name)]),
);

/** key → domän (utan schema). Tomt för okänd nyckel. */
export const HOUSE_DOMAINS: Record<string, string> = Object.fromEntries(
  [...BY_KEY.values()].map((h) => [h.key, (h.domain ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "")]),
);

export const HOUSE_KEYS: string[] = Object.keys(HOUSE_NAMES);

/** Visningsnamn för en husnyckel; okänd nyckel → versalisera (fallback). */
export function houseName(key: string): string {
  if (!key) return key;
  return HOUSE_NAMES[key] ?? (key.charAt(0).toUpperCase() + key.slice(1));
}
