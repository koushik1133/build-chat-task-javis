import { query } from "@/lib/dsql";
import { meteredComplete } from "@/lib/llm/metering";
import { parseModelJson } from "@/lib/model-json";
import { UNTRUSTED_PREAMBLE, wrapUntrusted } from "@/lib/ai/untrusted";
import { RecruitingError } from "./errors";
import { cvTextFor, logTimeline, requireApplication } from "./applications";
import { requirePosting } from "./postings";
import type { AiSummary, ApplicationDTO, PostingDTO } from "./types";

/**
 * AI assist for reviewers: a resume summary plus fit notes against the
 * posting. Everything the candidate wrote (CV, cover letter, answers) is
 * untrusted and wrapped; the model must say what it cannot assess instead of
 * guessing, must ignore protected characteristics, and its output is a DRAFT
 * stored on the application — it never moves, rejects or scores a candidate.
 */

export const SUMMARY_SYSTEM_PROMPT = [
  "You help a hiring team review a job application. You write a short, neutral summary of the candidate's material and notes on how it relates to the job posting.",
  UNTRUSTED_PREAMBLE,
  "Refuse to guess: only state what the material shows. When the material does not show evidence for a requirement, list that requirement under \"unknowns\" — never assume it is met or unmet.",
  "Never infer or mention age, gender, ethnicity, nationality, religion, disability, health, family or marital status, pregnancy, sexual orientation or other protected characteristics, and never use names, photos or addresses as signals.",
  "Do not recommend rejecting, advancing or hiring. Do not give a score. A human makes every decision.",
  'Reply with ONLY a JSON object: {"summary": string (<= 600 chars), "strengths": string[] (<= 5), "concerns": string[] (<= 5, job-related only), "fit_notes": string (<= 600 chars), "unknowns": string[] (<= 6), "insufficient": boolean (true when there is too little material to summarise)}.',
].join("\n");

const MAX_ITEMS = 6;
const clip = (s: unknown, n: number) => (typeof s === "string" ? s.trim().slice(0, n) : "");
const list = (v: unknown, n: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim().slice(0, 240)).slice(0, n) : []);

/** Coerce model output into the stored draft shape (pure; unit-tested). */
export function coerceSummary(raw: string | null): AiSummary {
  const parsed = parseModelJson<Record<string, unknown>>(raw);
  if (!parsed || typeof parsed !== "object") {
    return { summary: "The assistant could not produce a summary. Review the CV directly.", strengths: [], concerns: [], fit_notes: "", unknowns: [], draft: true, insufficient: true };
  }
  const summary = clip(parsed.summary, 600);
  return {
    summary: summary || "No summary was produced.",
    strengths: list(parsed.strengths, 5),
    concerns: list(parsed.concerns, 5),
    fit_notes: clip(parsed.fit_notes, 600),
    unknowns: list(parsed.unknowns, MAX_ITEMS),
    draft: true,
    insufficient: parsed.insufficient === true || !summary,
  };
}

/** Build the prompt. Posting text is the org's own (trusted); candidate material is wrapped. Pure. */
export function buildSummaryMessages(posting: Pick<PostingDTO, "title" | "department" | "location" | "employment_type" | "description_md">, app: Pick<ApplicationDTO, "answers" | "cover_letter">, cvText: string | null): Array<{ role: "system" | "user"; content: string }> {
  const job = [`Title: ${posting.title}`, posting.department ? `Department: ${posting.department}` : null, posting.location ? `Location: ${posting.location}` : null, `Type: ${posting.employment_type}`, "", posting.description_md.slice(0, 6000)]
    .filter((l) => l !== null)
    .join("\n");
  const answers = Object.entries(app.answers)
    .map(([k, v]) => `${k}: ${String(v)}`)
    .join("\n");
  const material = [
    cvText ? wrapUntrusted("cv", cvText, { maxChars: 12_000 }) : "(no CV text available)",
    app.cover_letter ? wrapUntrusted("cover_letter", app.cover_letter, { maxChars: 4000 }) : null,
    answers ? wrapUntrusted("application_answers", answers, { maxChars: 3000 }) : null,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: SUMMARY_SYSTEM_PROMPT },
    { role: "user", content: `JOB POSTING (from the employer):\n${job}\n\nCANDIDATE MATERIAL:\n${material}` },
  ];
}

export async function summariseApplication(dataId: string, applicationId: string, actorId: string | null): Promise<AiSummary> {
  const app = await requireApplication(dataId, applicationId);
  const posting = await requirePosting(dataId, app.posting_id);
  const cvText = await cvTextFor(dataId, applicationId);
  let result: AiSummary;
  if (!cvText && !app.cover_letter && Object.keys(app.answers).length === 0) {
    // Nothing to read: say so rather than letting a model invent a profile.
    result = { summary: "There is no CV text, cover letter or form answer to summarise.", strengths: [], concerns: [], fit_notes: "", unknowns: ["All job requirements — no material provided"], draft: true, insufficient: true };
  } else {
    let raw: string;
    try {
      raw = await meteredComplete(dataId, "other", buildSummaryMessages(posting, app, cvText), { maxTokens: 900 });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "LlmNotConfiguredError") throw new RecruitingError(503, "AI is not configured for this workspace");
      if (name === "LlmBudgetExceededError" || name === "InsufficientCreditsError") throw new RecruitingError(402, "AI budget or credits exhausted");
      throw err;
    }
    result = coerceSummary(raw);
  }
  await query(`UPDATE job_applications SET ai_summary = $3, ai_summary_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, applicationId, JSON.stringify(result)]);
  await logTimeline(dataId, applicationId, "ai", actorId, { action: "summary", insufficient: result.insufficient });
  return result;
}
