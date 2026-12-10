/**
 * Lokal LLM (owner 2026-12-10: "kör våra lokala modeller"). När LOCAL_LLM_URL är satt går
 * ALLA LLM-anrop (kategorisering, bild-/plåtläsning, sökexpansion, prisjämförelse-verifiering)
 * till ägarens egen OpenAI-kompatibla server och ALDRIG till OpenRouter. Utan LOCAL_LLM_URL
 * gäller den gamla OpenRouter-kedjan oförändrat.
 *
 *   LOCAL_LLM_URL    t.ex. http://172.17.0.1:18802/v1/chat/completions (tunnel till Dell, Qwen4)
 *   LOCAL_LLM_MODEL  modellnamn/alias (default Qwen4-35B-A3B; läser även bilder)
 *   LOCAL_LLM_TIMEOUT_MS  per anrop (default 180 s; batchar på ~40 objekt)
 */

export const LOCAL_LLM_URL = process.env.LOCAL_LLM_URL ?? "";
export const LOCAL_LLM_MODEL = process.env.LOCAL_LLM_MODEL ?? "Qwen4-35B-A3B";

export function useLocalLlm(): boolean {
  return LOCAL_LLM_URL !== "";
}

/** Finns någon LLM att anropa (lokal eller OpenRouter)? Ersätter nyckelkontrollerna. */
export function llmConfigured(): boolean {
  return useLocalLlm() || !!process.env.OPENROUTER_API_KEY;
}

export let lastLocalError: string | null = null;

/** Ett anrop mot den lokala servern. Null vid fel/tomt svar (anroparen behandlar som "ingen LLM"). */
export async function callLocalLlm(
  content: unknown,
  opts: { signal?: AbortSignal; maxTokens?: number } = {},
): Promise<string | null> {
  try {
    const res = await fetch(LOCAL_LLM_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: LOCAL_LLM_MODEL,
        messages: [{ role: "user", content }],
        max_tokens: opts.maxTokens ?? 8000,
        temperature: 0,
        // Strukturerade svar (JSON) → ingen tankekedja; den bränner tid och tokens här.
        chat_template_kwargs: { enable_thinking: false },
      }),
      signal: opts.signal ?? AbortSignal.timeout(Number(process.env.LOCAL_LLM_TIMEOUT_MS) || 180_000),
    });
    if (!res.ok) {
      lastLocalError = `lokal LLM HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`;
      return null;
    }
    const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = j.choices?.[0]?.message?.content ?? "";
    if (!text) lastLocalError = "lokal LLM: tomt svar";
    return text || null;
  } catch (e) {
    lastLocalError = `lokal LLM: ${(e as Error).message.slice(0, 200)}`;
    return null;
  }
}
