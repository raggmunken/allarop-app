/**
 * Barnebys/Skeleton-hus — alla kör samma Skeleton-plattform (bbys.io). EN
 * config-driven FlatSource räcker (som GAK/Bidflow). Enumerate ur
 * /{locale}/inventories/ ... ; lot data ur HTML (REST base needs a token).
 * Lägg till nytt hus = en rad här.
 */

export interface BarnebysHouseConfig {
  key: string;
  name: string;
  baseUrl: string;
  domain: string;
  /** Locale-prefix i URL:erna (sv-SE, da-DK, nb-NO ...). */
  locale: string;
}

export const BARNEBYS_HOUSES: BarnebysHouseConfig[] = [
  { key: "barnebys-aggregator-skeleton", name: "Barnebys (aggregator + Skeleton)", baseUrl: "https://www.barnebys.se", domain: "barnebys.se", locale: "sv-SE" },
  { key: "olsens-auktioner", name: "Olséns Auktioner", baseUrl: "https://www.olsensauktioner.se", domain: "olsensauktioner.se", locale: "sv-SE" },
  { key: "balsta-auktionshall", name: "Bålsta Auktionshall", baseUrl: "https://balstaauktionshall.nu", domain: "balstaauktionshall.nu", locale: "sv-SE" },
  { key: "malardalens-auktioner-ab", name: "Mälardalens Auktioner AB", baseUrl: "https://www.malardalensauktioner.se", domain: "malardalensauktioner.se", locale: "sv-SE" },
  { key: "dalarnas-auktionsbyra-ab", name: "Dalarnas Auktionsbyrå AB", baseUrl: "https://www.dalarnasauktionsbyra.se/sv-SE", domain: "dalarnasauktionsbyra.se", locale: "sv-SE" },
  { key: "probus-auktioner-ab", name: "Probus Auktioner AB", baseUrl: "https://probusauktioner.se/", domain: "probusauktioner.se", locale: "sv-SE" },
  { key: "dyrgripen-handelshus-ab", name: "Dyrgripen Handelshus AB", baseUrl: "https://www.dyrgripen.se/sv-SE", domain: "dyrgripen.se", locale: "sv-SE" },
  { key: "lp-foto-auktioner", name: "LP Foto Auktioner", baseUrl: "http://www.lpfoto.se", domain: "lpfoto.se", locale: "sv-SE" },
  { key: "kanonauktioner", name: "Kanonauktioner", baseUrl: "http://kanonauktioner.se/", domain: "kanonauktioner.se", locale: "sv-SE" },
  { key: "conap-auktioner", name: "Conap Auktioner", baseUrl: "https://www.conap.se", domain: "conap.se", locale: "sv-SE" },
  { key: "bergviks-auktionstjanst", name: "Bergviks Auktionstjänst", baseUrl: "https://www.auktionstjanst.se/sv-SE", domain: "auktionstjanst.se", locale: "sv-SE" },
  { key: "haderslev-auktion", name: "Haderslev Auktion", baseUrl: "http://www.haderslevauktion.dk", domain: "haderslevauktion.dk", locale: "da-DK" },
  { key: "karlssons-auktioner-ab", name: "Karlssons Auktioner AB", baseUrl: "https://www.karlssonsauktioner.se/sv-SE", domain: "karlssonsauktioner.se", locale: "sv-SE" },
  { key: "jamtloppan", name: "Jämtloppan", baseUrl: "http://www.jamtloppan.se/", domain: "jamtloppan.se", locale: "sv-SE" },
  { key: "myntauktioner-i-sverige-ab", name: "Myntauktioner i Sverige AB", baseUrl: "http://www.myntauktioner.se", domain: "myntauktioner.se", locale: "sv-SE" },
  { key: "knutson-och-bloom-auktioner", name: "Knutson och Bloom Auktioner", baseUrl: "https://www.knutsonbloomauktioner.se/sv-SE", domain: "knutsonbloomauktioner.se", locale: "sv-SE" },
  { key: "snapphane-auktioner", name: "Snapphane Auktioner", baseUrl: "http://www.snapphaneauktioner.se", domain: "snapphaneauktioner.se", locale: "sv-SE" },
  { key: "ystads-auktioner", name: "Ystads auktioner", baseUrl: "https://www.ystadsauktioner.se", domain: "ystadsauktioner.se", locale: "sv-SE" },
  { key: "laholms-auktioner", name: "Laholms Auktioner", baseUrl: "https://www.laholmsauktioner.se/sv-SE", domain: "laholmsauktioner.se", locale: "sv-SE" },
  { key: "hallands-auktionsverk-ab", name: "Hallands Auktionsverk AB", baseUrl: "http://www.hallandsauktionsverk.se", domain: "hallandsauktionsverk.se", locale: "sv-SE" },
  { key: "rekomo-auctions", name: "Rekomo Auctions", baseUrl: "https://www.rekomoauctions.se/sv-SE", domain: "rekomoauctions.se", locale: "sv-SE" },
  { key: "auktionen-pa-bruket", name: "Auktionen på Bruket", baseUrl: "https://www.auktionenpabruket.se/sv-SE", domain: "auktionenpabruket.se", locale: "sv-SE" },
  { key: "auksjonshallen", name: "Auksjonshallen", baseUrl: "https://auksjon.auksjonshallen.no/nb-NO", domain: "auksjon.auksjonshallen.no", locale: "nb-NO" },
  { key: "auktionshuset-karat", name: "Auktionshuset Karat", baseUrl: "https://www.auktionshusetkarat.se/sv-SE", domain: "auktionshusetkarat.se", locale: "sv-SE" },
  { key: "lilienbergs-fine-auctions", name: "Lilienbergs Fine Auctions", baseUrl: "https://www.lilienbergs.com/sv-SE", domain: "lilienbergs.com", locale: "sv-SE" },
  { key: "leksand-auktionsverk", name: "Leksand Auktionsverk", baseUrl: "https://www.auktionsverk.se/sv-SE", domain: "auktionsverk.se", locale: "sv-SE" },
  { key: "ingelmark-antik-och-design-ab", name: "Ingelmark Antik och Design AB", baseUrl: "https://www.ingelmark.se/sv-SE", domain: "ingelmark.se", locale: "sv-SE" },
];
