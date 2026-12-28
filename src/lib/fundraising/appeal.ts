import { z } from "zod";
import { meteredComplete } from "@/lib/llm/metering";
import { UNTRUSTED_PREAMBLE, wrapUntrusted } from "@/lib/ai/untrusted";
import { businessName } from "@/lib/money/quotes";
import { fmtMinorMoney as formatMoney } from "@/lib/money/minor";
import { FundError } from "./http";
import { getCampaign } from "./campaigns";

/**
 * AI-drafted fundraising appeal. Draft only: nothing is sent or saved. The campaign story is written by
 * staff but may quote supporters, so it is wrapped as untrusted data.
 */

export const AppealInputSchema = z
  .object({
    campaign_id: z.string().min(1).max(100),
    audience: z.enum(["all", "lapsed", "major", "recurring", "new"]).default("all"),
    channel: z.enum(["email", "sms", "social"]).default("email"),
    tone: z.enum(["warm", "urgent", "grateful", "formal"]).default("warm"),
    notes: z.string().trim().max(1000).optional(),
  })
  .strict();
export type AppealInput = z.infer<typeof AppealInputSchema>;

export interface AppealDraft {
  subject: string | null;
  body: string;
  campaign_id: string;
  channel: AppealInput["channel"];
}

const AUDIENCE: Record<AppealInput["audience"], string> = {
  all: "all supporters",
  lapsed: "supporters who have not given for over a year (re-engage them gently, no guilt)",
  major: "major donors (personal, specific about impact)",
  recurring: "monthly supporters (thank them first, then the ask)",
  new: "people who gave for the first time recently (welcome them)",
};

function parse(raw: string, channel: AppealInput["channel"]): { subject: string | null; body: string } {
  const text = raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  try {
    const v = JSON.parse(text) as { subject?: unknown; body?: unknown };
    if (typeof v.body === "string" && v.body.trim()) return { subject: channel === "email" && typeof v.subject === "string" ? v.subject.trim().slice(0, 200) : null, body: v.body.trim().slice(0, 6000) };
  } catch {
    // fall through to prose
  }
  return { subject: null, body: text.slice(0, 6000) };
}

export async function draftAppeal(dataId: string, input: AppealInput): Promise<AppealDraft> {
  const c = await getCampaign(dataId, input.campaign_id);
  if (!c) throw new FundError("not_found", "Campaign not found", 404);
  const org = await businessName(dataId);
  const p = c.progress;
  const facts = [
    `Organisation: ${org}`,
    `Campaign: ${c.title}`,
    c.summary ? `Summary: ${c.summary}` : null,
    `Goal: ${formatMoney(c.goal_minor, c.currency)}; raised so far ${formatMoney(p.total_minor, c.currency)}${p.pct !== null ? ` (${p.pct}%)` : ""} from ${p.donors} donors${p.matched_minor > 0 ? `, including ${formatMoney(p.matched_minor, c.currency)} in matched gifts` : ""}.`,
    c.ends_at ? `Ends: ${c.ends_at.slice(0, 10)}` : null,
  ].filter(Boolean).join("\n");
  const len = input.channel === "sms" ? "at most 300 characters, no subject" : input.channel === "social" ? "at most 600 characters, no subject, one call to action" : "150-250 words with a short subject line";
  const raw = await meteredComplete(
    dataId,
    "generate",
    [
      {
        role: "system",
        content:
          `You write fundraising appeals for a charity or creator. Be honest and specific: use only the facts given, never invent statistics, beneficiaries or deadlines. ` +
          `Audience: ${AUDIENCE[input.audience]}. Tone: ${input.tone}. Length: ${len}. Use the placeholder {{donate_link}} where the donation link goes and {{first_name}} for the greeting. ` +
          `Reply with ONLY JSON: {"subject": "<subject or null>", "body": "<message>"}.\n\n${UNTRUSTED_PREAMBLE}`,
      },
      { role: "user", content: `${facts}\n\n${wrapUntrusted("campaign_story", (c.story_md ?? "").slice(0, 4000))}${input.notes ? `\n\nStaff notes: ${input.notes}` : ""}` },
    ],
    { temperature: 0.6, maxTokens: 700 }
  );
  const out = parse(raw, input.channel);
  return { ...out, campaign_id: c.id, channel: input.channel };
}
