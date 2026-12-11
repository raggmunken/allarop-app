/**
 * Återanvändbar stealth-browser (CloakBrowser) för sajter bakom Cloudflare/bot-
 * management som fingeravtryckar vanliga HTTP-klienter (t.ex. Blinto: Node-fetch
 * och curl kan blockas, men en riktig stealth-Chromium släpps igenom). Detta är
 * STANDARDVÄGEN för all browser-/bot-skyddad åtkomst (användarens beslut: säkrast).
 *
 * En enda browser-instans startas lazy och återanvänds (billigt per sida). I CLI
 * stängs den via `closeBrowser()`; i schemaläggaren lever den med processen.
 * Kräver paketet "cloakbrowser" (laddar ~535 MB stealth-Chromium första gången).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
let browserPromise: Promise<any> | null = null;

async function getBrowser(): Promise<any> {
  if (!browserPromise) {
    browserPromise = (async () => {
      let launch: ((o?: unknown) => Promise<any>) | undefined;
      try {
        ({ launch } = (await import("cloakbrowser")) as any);
      } catch {
        throw new Error(
          "cloakbrowser saknas. Installera med `npm i cloakbrowser` (krävs för " +
            "browser-/Cloudflare-skyddade hus som Blinto).",
        );
      }
      return launch!({ humanize: true, headless: true });
    })();
  }
  return browserPromise;
}

export interface BrowserFetchOptions {
  /** "domcontentloaded" (default) eller "networkidle" om data laddas via JS. */
  waitUntil?: "load" | "domcontentloaded" | "networkidle";
  /** Extra väntan (ms) efter navigering, t.ex. för Cloudflare-JS eller XHR. */
  dwellMs?: number;
  /** Timeout per navigering (ms). */
  timeoutMs?: number;
  /** Hur länge (ms) att vänta ut en bot-utmaning som auto-reloadar sidan. */
  settleMs?: number;
}

/**
 * Markörer för en bot-utmaning (AWS WAF / Cloudflare) i stället för den riktiga
 * sidan. Utmaningsskalet är litet och bär en av dessa; den riktiga sidan är stor
 * och saknar dem.
 */
const CHALLENGE_MARKERS =
  /challenge-container|gokuProps|token\.awswaf\.com|AwsWafIntegration|cf-challenge|challenge-platform|Just a moment|Checking your browser/i;

function sleep(page: any, ms: number): Promise<void> {
  return page.waitForTimeout?.(ms) ?? new Promise((r) => setTimeout(r, ms));
}

/**
 * Läs sidans FÄRDIGRENDERADE HTML och vänta ut eventuel bot-utmaning (AWS WAF /
 * Cloudflare) som auto-reloadar sidan (`window.location.reload`). Pollar över
 * reloaden — vilket även undviker Playwrights "page is navigating" race på
 * `page.content()` — och returnerar så fort RIKTIG (icke-utmaning) content
 * dyker upp, annars det sista sågna html vid deadline. För en vanlig (ej
 * utmanad) sida returnerar första varvet direkt → ingen extra latency.
 */
async function settleContent(page: any, windowMs: number): Promise<string> {
  const deadline = Date.now() + windowMs;
  let last = "";
  for (;;) {
    try {
      await page.waitForLoadState("domcontentloaded", { timeout: 2500 });
    } catch {
      /* fortfarande i navigering — loopa */
    }
    let html = "";
    try {
      html = await page.content();
    } catch {
      html = ""; // mitt i navigering — behåll föregående
    }
    if (html && !CHALLENGE_MARKERS.test(html.slice(0, 4000))) return html;
    if (html) last = html;
    if (Date.now() > deadline) return last;
    await sleep(page, 1000);
  }
}

/** Hämta en sidas FÄRDIGRENDERADE HTML via stealth-browsern. */
export async function browserFetch(
  url: string,
  opts: BrowserFetchOptions = {},
): Promise<string> {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.goto(url, {
      waitUntil: opts.waitUntil ?? "domcontentloaded",
      timeout: opts.timeoutMs ?? 45_000,
    });
    const html = await settleContent(page, opts.settleMs ?? 20_000);
    if (opts.dwellMs) {
      await sleep(page, opts.dwellMs);
      // Dwell kan låta sen JS hydratera sidan; reread (bara om det blev mer).
      const reread = await page.content().catch(() => null);
      if (reread && reread.length > html.length) return reread;
    }
    return html;
  } finally {
    await page.close?.().catch(() => {});
  }
}

export interface BrowserApiRequest {
  path: string; // absolut path på origin, t.ex. "/include/httprequest_4MaxBid?id=1"
  method?: string;
  body?: string;
  headers?: Record<string, string>;
}

export interface BrowserApiOptions {
  concurrency?: number;
  chunk?: number;
  /** Sida att köra XHR:na ifrån (bär cf-/waf-cookien). */
  sessionPath?: string;
  /** Vänta ut bot-utmaning som auto-reloadar session-sidan (ms). */
  settleMs?: number;
}

/**
 * Kör en uppsättning in-page `fetch`-anrop från en session-sida på `origin`.
 * Eftersom de görs i den riktiga (Cloudflare-godkända) browsern bär de cf-cookien
 * och slipper fingeravtryck — men utan att rendera en sida per anrop (snabbt: en
 * XHR ~100-300 ms i stället för ~4 s sidladdning). Returnerar svarstexterna i
 * inskickad ordning (null vid fel). Batchas internt med begränsad samtidighet.
 *
 * Används för Blintos live-data-API (4MaxBid/getAuctionData) i stället för att
 * rendera ~950 objektsidor.
 */
export async function browserApi(
  origin: string,
  requests: BrowserApiRequest[],
  opts: BrowserApiOptions = {},
): Promise<(string | null)[]> {
  if (requests.length === 0) return [];
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.goto(`${origin}${opts.sessionPath ?? "/"}`, {
      waitUntil: "domcontentloaded",
      timeout: 60_000,
    });
    // Vänta ut bot-utmaning (auto-reload) så XHR:na körs i den godkända sessionen.
    await settleContent(page, opts.settleMs ?? 20_000);
    await sleep(page, 800);
    const concurrency = opts.concurrency ?? 6;
    const chunk = opts.chunk ?? 200;
    const out: (string | null)[] = [];
    for (let i = 0; i < requests.length; i += chunk) {
      const slice = requests.slice(i, i + chunk);
      // OBS: callbacken serialiseras till browsern → använd BARA inline anonyma
      // arrow-funktioner (inga namngivna funktioner), annars injicerar esbuild/tsx
      // en `__name`-hjälpare som inte finns i sidkontexten ("__name is not defined").
      // Samtidighet via batchad Promise.all i stället för en namngiven worker-pool.
      const res: (string | null)[] = await page.evaluate(
        async ({ reqs, conc }: { reqs: BrowserApiRequest[]; conc: number }) => {
          const results: (string | null)[] = new Array(reqs.length).fill(null);
          for (let i = 0; i < reqs.length; i += conc) {
            const batch = reqs.slice(i, i + conc);
            const settled = await Promise.all(
              batch.map((r) =>
                fetch(r.path, { method: r.method ?? "GET", headers: r.headers, body: r.body })
                  .then((resp) => resp.text())
                  .catch(() => null),
              ),
            );
            for (let j = 0; j < settled.length; j++) results[i + j] = settled[j] ?? null;
          }
          return results;
        },
        { reqs: slice, conc: concurrency },
      );
      out.push(...res);
    }
    return out;
  } finally {
    await page.close?.().catch(() => {});
  }
}

/** Stäng browsern (CLI/avslut). Säker att anropa även om den aldrig startades. */
export async function closeBrowser(): Promise<void> {
  if (!browserPromise) return;
  const p = browserPromise;
  browserPromise = null;
  try {
    const browser = await p;
    await browser.close?.();
  } catch {
    /* redan stängd / aldrig startad */
  }
}
