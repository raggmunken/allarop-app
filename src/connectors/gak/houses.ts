/**
 * Hus på samma custom-PHP-plattform som Göteborgs Auktionskammare (identisk markup:
 * /auktion/objekt-översikt + data-item-id-kort + /auktion/objekt/{slug}/{id} + itemDescription).
 * EN config-driven connector räcker (som Bidflow). Lägg till nytt hus = en rad här
 * (verifiera att {baseUrl}/auktion/objekt-översikt ger data-item-id-kort).
 */

export interface GakHouseConfig {
  house: string;
  name: string;
  seller: string;
  baseUrl: string;
  domain: string;
  /** Husets ort när objekten saknar egen (en enda försäljningsadress). */
  location?: string;
}

export const GAK_HOUSES: GakHouseConfig[] = [
  {
    house: "gak",
    name: "Göteborgs Auktionskammare",
    seller: "Göteborgs Auktionskammare",
    baseUrl: "https://goteborgsauktionskammare.se",
    domain: "goteborgsauktionskammare.se",
    location: "Göteborg", // Kullegata 6, 436 32 Askim (husets egen sajt, 2026-12)
  },
  {
    house: "auktionskammaren",
    name: "Auktionskammaren",
    seller: "Auktionskammaren",
    baseUrl: "https://auktionskammaren.se",
    domain: "auktionskammaren.se",
  },
];
