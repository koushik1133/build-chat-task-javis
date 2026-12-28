/**
 * What to show for a refused AI request, in the browser. The refusals `llmErrorResponse` makes (limit reached, budget
 * spent, no credits, not set up) carry a `code` and a sentence written for people; anything else gets `fallback`.
 * Some other refusals repeat the bare code as `error` and put the sentence in `detail`.
 */
export async function aiErrorText(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { code?: unknown; error?: unknown; detail?: unknown } | null;
  if (typeof body?.code !== "string") return fallback;
  const text = body.error === body.code ? body.detail : body.error;
  return typeof text === "string" && text ? text : fallback;
}
