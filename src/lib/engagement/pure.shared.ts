/**
 * The part of `./pure` that screens import. No zod here, so it stays out of browser bundles; `./pure` re-exports
 * all of it, so server code is unchanged.
 */
import type { SurveyKind, Question } from "./pure";

export function defaultQuestions(kind: SurveyKind): Question[] {
  if (kind === "nps") return [{ id: "score", type: "nps", label: "How likely are you to recommend us to a friend or colleague?", required: true }, { id: "comment", type: "text", label: "What is the main reason for your score?" }];
  if (kind === "csat") return [{ id: "score", type: "rating", label: "How satisfied were you with your experience?", required: true }, { id: "comment", type: "text", label: "Anything we could do better?" }];
  return [{ id: "q1", type: "text", label: "Tell us how we did", required: true }];
}
