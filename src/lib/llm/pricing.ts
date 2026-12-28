/**
 * USD per 1M tokens: [input, output]. Kept deliberately small and easy to
 * edit; unknown models fall back to a conservative default so caps still bite.
 */
export const PRICES_PER_M: Record<string, [number, number]> = {
  "openai/gpt-oss-120b": [0.33, 0.71],
  "openai/gpt-oss-20b": [0.17, 0.36],
  // The price from 1 January 2027; half that before.
  "gemini-3.8-flash": [1.5, 7.5],
  "gemini-3.6-flash": [1.5, 7.5],
  "gemini-3.5-flash-lite": [0.3, 2.5],
  "gemini-3.1-flash-lite": [0.25, 1.5],
};

export const DEFAULT_PRICE_PER_M: [number, number] = [1.0, 3.0];

export function estimateCostMicros(model: string, promptTokens: number, completionTokens: number): number {
  const [inP, outP] = PRICES_PER_M[model] ?? DEFAULT_PRICE_PER_M;
  const usd = (promptTokens / 1e6) * inP + (completionTokens / 1e6) * outP;
  return Math.round(usd * 1e6);
}

export const microsToUsd = (micros: number): number => micros / 1e6;
export const usdToMicros = (usd: number): number => Math.round(usd * 1e6);
