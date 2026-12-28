import { heuristicMapping, holdsRates, type Mapping, type MappingSuggestion } from "./mapping";
import type { ImportTarget } from "./targets";

interface AiReply {
  mapping?: Record<string, unknown>;
}

/**
 * Heuristic first; LLM refinement when configured (and not disabled). The
 * model answer is validated against real headers/fields and never trusted
 * for required fields the heuristic mapped with high confidence.
 */
export async function suggestMapping(
  headers: string[],
  sampleRows: string[][],
  target: ImportTarget,
  opts: { useAi?: boolean; dataId?: string } = {}
): Promise<MappingSuggestion> {
  const base = heuristicMapping(headers, sampleRows, target);
  // The model call is paid for by a workspace, so there is none without one.
  const { dataId } = opts;
  if (opts.useAi === false || !dataId) return base;

  let configured = false;
  try {
    const { isLlmConfigured } = await import("@/lib/llm");
    configured = isLlmConfigured();
  } catch {
    configured = false;
  }
  if (!configured) return base;

  // Only bother the model when something is still unmapped or shaky.
  const shaky = target.fields.filter((f) => base.mapping[f.key] === null || (base.confidence[f.key] ?? 0) < 0.8);
  if (shaky.length === 0 || headers.length === 0) return base;

  try {
    const { complete } = await import("@/lib/llm");
    const { parseModelJson } = await import("@/lib/model-json");
    const samples = sampleRows.slice(0, 3).map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? "").slice(0, 60)])));
    const prompt = [
      `You map CSV columns onto fields of the "${target.label}" table.`,
      `Fields (key: type — meaning):`,
      ...target.fields.map((f) => `- ${f.key}: ${f.type}${f.values ? ` one of ${f.values.join("/")}` : ""} — ${f.description ?? f.label}${f.required ? " (required)" : ""}`),
      `CSV headers: ${JSON.stringify(headers)}`,
      `Sample rows: ${JSON.stringify(samples)}`,
      `Current best guess: ${JSON.stringify(base.mapping)}`,
      `Reply with ONLY JSON: {"mapping": {"<fieldKey>": "<exact header>" | null, ...}}. Use each header at most once. Omit fields you are unsure about.`,
    ].join("\n");
    const raw = await complete(dataId, [{ role: "user", content: prompt }], { retries: 0, maxTokens: 600 });
    const reply = parseModelJson<AiReply>(raw);
    if (!reply || typeof reply.mapping !== "object" || reply.mapping === null) return base;

    const headerSet = new Set(headers);
    const fieldKeys = new Set(target.fields.map((f) => f.key));
    const mapping: Mapping = { ...base.mapping };
    const confidence = { ...base.confidence };
    const used = new Set(Object.values(mapping).filter((v): v is string => Boolean(v)));
    let changed = false;
    for (const [field, header] of Object.entries(reply.mapping)) {
      if (!fieldKeys.has(field)) continue;
      if (header !== null && typeof header !== "string") continue;
      // Keep confident heuristic picks.
      if (mapping[field] && (confidence[field] ?? 0) >= 0.8) continue;
      if (header === null) {
        if (mapping[field]) {
          used.delete(mapping[field] as string);
          mapping[field] = null;
          delete confidence[field];
          changed = true;
        }
        continue;
      }
      if (!headerSet.has(header) || (used.has(header) && mapping[field] !== header)) continue;
      if (target.fields.find((f) => f.key === field)?.type === "percent" && !holdsRates(header, sampleRows.map((r) => r[headers.indexOf(header)] ?? ""))) continue;
      if (mapping[field]) used.delete(mapping[field] as string);
      mapping[field] = header;
      confidence[field] = 0.85;
      used.add(header);
      changed = true;
    }
    if (!changed) return base;
    return { mapping, confidence, unmappedHeaders: headers.filter((h) => !used.has(h)), source: "ai" };
  } catch (err) {
    console.warn("[import] AI mapping refinement failed, using heuristic:", err instanceof Error ? err.message : err);
    return base;
  }
}
