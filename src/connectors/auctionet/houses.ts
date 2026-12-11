/**
 * Auctionet-medlemshus: svenska (och några nordiska) auktionssällskap vars
 * budgivning ligger på Auctionets plattform. Varje hus = ett Auctionet company_id.
 * Hämtas via Auctionets öppna items-API (company_id-filtrerat) och lagras som
 * egna hus. company_id verifierat mot den live-katalogens `house`-fält 2026-12-11.
 */

export interface AuctionetHouse {
  key: string;
  name: string;
  companyId: number;
  domain: string;
}

export const AUCTIONET_HOUSES: AuctionetHouse[] = [
  { key: "halmstads-auktionskammare", name: "Halmstads Auktionskammare", companyId: 231, domain: "halmstadsauktionskammare.se" },
  { key: "stockholms-auktionsverk", name: "Stockholms Auktionsverk", companyId: 239, domain: "stockholmsauktionsverk.com" },
  { key: "auktionshuset-kolonn-ab", name: "Auktionshuset Kolonn", companyId: 1, domain: "kolonn.se" },
  { key: "auktionshuset-gomer-amp-andersson", name: "Gomér & Andersson", companyId: 9, domain: "gomer.se" },
  { key: "auktionshuset-thelin-amp-johansson-ab", name: "Auktionshuset Thelin & Johansson", companyId: 46, domain: "thelin.se" },
  { key: "auktionshuset-thorner-amp-ek-ab", name: "Auktionshuset Thörner & Ek", companyId: 411, domain: "thorner.se" },
  { key: "bjornssons-auktionskammare", name: "Björnssons Auktionskammare", companyId: 323, domain: "bjornsson.se" },
  { key: "boras-auktionshall", name: "Borås Auktionshall", companyId: 604, domain: "borasauktionshall.se" },
  { key: "crafoord-auktioner-ab", name: "Crafoord Auktioner", companyId: 232, domain: "crafoord.se" },
  { key: "formstad-auktioner-ab", name: "Formstad Auktioner", companyId: 405, domain: "formstad.se" },
  { key: "garpenhus-konst-amp-auktion-ab", name: "Garpenhus Konst & Auktion", companyId: 4, domain: "garpenhus.se" },
  { key: "goteborgs-auktionsverk", name: "Göteborgs Auktionsverk", companyId: 10, domain: "goteborgsauktionsverk.se" },
  { key: "helsingborgs-auktionskammare-ab", name: "Helsingborgs Auktionskammare", companyId: 11, domain: "helsingborgsauktionskammare.se" },
  { key: "helsingborgs-auktionsverk-hav-ab", name: "Stockholms Auktionsverk Helsingborg", companyId: 241, domain: "stockholmsauktionsverk.com" },
  { key: "hammaro-auktionsverk", name: "Karlstad Hammarö Auktionsverk", companyId: 243, domain: "hammaro.se" },
  { key: "kalmar-auktionsverk-ab", name: "Kalmar Auktionsverk", companyId: 49, domain: "kalmarauktionsverk.se" },
  { key: "limhamns-auktionsbyra", name: "Limhamns Auktionsbyrå", companyId: 322, domain: "limhamn.se" },
  { key: "lysekils-auktionsbyra", name: "Lysekils Auktionsbyrå", companyId: 102, domain: "lysekil.se" },
  { key: "roslagens-antik-och-auktionsverk-ab", name: "Roslagens Antik & Auktionsverk", companyId: 321, domain: "roslagen.se" },
  { key: "stadsauktion-sundsvall-ab", name: "Stadsauktion Sundsvall", companyId: 48, domain: "stadsauktionsundsvall.se" },
  { key: "auktionsfirma-kenneth-svensson-i-kalmar-ab", name: "Auktionsfirma Kenneth Svensson", companyId: 398, domain: "kennethsvensson.se" },
];
