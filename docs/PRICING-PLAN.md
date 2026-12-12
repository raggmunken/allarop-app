# Prisuppskattning per lot och per enhet (plan)

Status: utkast 2026-12-12. Ägare: Rasmus. Körs med riktiga annonser, inga syntetiska.

## Mål

1. **Pris per lot** (totalt för det som säljs) och **pris per enhet** (per skiva, skruv, st, pall).
2. **Besparing vid auktion jämfört med nytt**: `nypris × antal − auktionstotal (inkl. avgifter, moms)`.
3. Mätbart bättre än dagens metod (ordstamsmatchning mot sålda objekt), mätt på sålda objekt där facit finns.

## Steg

### 1. Strukturerad extraktion ur annonsen
- Lokal vision-/textmodell får titel, beskrivning och huvudbild. Utdata är JSON enligt ett fast schema (`is_lot`, `product_type`, `unit`, `units_per_lot`, `unit_size`, `condition`, `is_construction_material`, `confidence`).
- `units_per_lot = null` när antalet inte framgår. Modellen får inte gissa.
- Schemat tvingas med `response_format: json_schema` (llama.cpp), temperatur 0, tänkande av.
- Mätning: andel giltig JSON, andel där `units_per_lot` stämmer mot en handmärkt delmängd (målet är 100 slumpvisa annonser per produktgrupp), och svarstid.

### 2. Pris per enhet
- `pris per enhet = slutpris / units_per_lot`, bara när `is_lot` och `units_per_lot` är satta och `confidence` inte är `låg`.
- Jämförs mot sålda rader med samma `product_type` och `unit_size`, inte mot ordstammar i titeln.
- Sålda rader med `final_total` i `price_history` är facit. Det finns cirka 3,4 miljoner.

### 3. Nypris
- Nypris hämtas från en källa per produkt: butikers prislistor eller katalogdata. Inget ska gissas av modellen.
- Börjar med gipsskruv och gipsskiva, där mängder och storlekar är lätta att matcha.

### 4. Besparingskalkyl
- `besparing = nypris × antal − auktionstotal`, både per lot och per enhet.
- Redovisas med osäkerhet: antal saknas → ingen besparing; `confidence = låg` → markeras.

## Modellval

- **Qwen4-35B-A3B** (live på Arc, 8802): körs i bakgrunden, en förfrågan i taget, så att allarops egen klassificering inte svälts.
- **Qwen3.8-27B** (garderob 2×3060): delad chattserver, används inte för batchjobb.
- **Qwen3-VL-8B** (finns i navbench-mappen): mindre och snabbare. Används som jämförelse på samma urval. Det avgörs av mätningen, inte av tro.

## Mätregler

- Samma urval, samma prompt, samma schema för alla modeller.
- Ett jämförelsetest per gång. Inga blandningar av modeller i samma körning.
- Resultaten skrivs till `/mnt/nvme/pricing/` som jsonl, med fel sparade och inte dolda.

## Öppet

- Vilka butiker kan vi läsa nypriser från, och på vilka villkor?
- Hur hanteras lotter med blandade produkter ("diverse verktyg")? Förslag: `is_lot` + `product_type = blandat`, och de räknas inte in i besparingen.
