import { query, queryOne } from "@/lib/dsql";
import { meteredComplete } from "@/lib/llm/metering";
import { UNTRUSTED_PREAMBLE, wrapUntrusted } from "@/lib/ai/untrusted";

export interface EnrichmentResult {
  research: string;
  subject: string;
  body: string;
}

/**
 * Sum up a captured enquiry and draft the business's reply to it. The draft pre-fills the Reply box on the Enquiries
 * screen, so it speaks for the business to its own visitor.
 *
 * Callable directly from server code (lead-capture routes) so the work never
 * has to round-trip through an HTTP endpoint — that older approach both
 * required a publicly reachable enrichment route and derived its target URL
 * from a caller-controlled `Origin` header.
 *
 * Anyone can send an enquiry, so the model call goes through `meteredComplete`: it counts against the workspace's AI
 * budget and credits and shows in its usage.
 *
 * Returns `null` when the lead does not exist for that owner, so callers can
 * distinguish "not found" from a genuine failure.
 */
export async function enrichLead(
  leadId: string,
  userId: string
): Promise<EnrichmentResult | null> {
  const lead = await queryOne<{ data: string }>(
    `SELECT data FROM site_leads WHERE id = $1 AND user_id = $2`,
    [leadId, userId]
  );
  if (!lead) return null;

  let leadData: unknown;
  try {
    leadData = JSON.parse(lead.data);
  } catch {
    // Stored payload is malformed — fall back to the raw text so enrichment
    // still produces something useful rather than throwing.
    leadData = lead.data;
  }

  const business = await queryOne<{ company_name: string | null; industry: string | null; product_desc: string | null }>(
    `SELECT company_name, industry, product_desc FROM business_profile WHERE user_id = $1`,
    [userId]
  );
  const facts = [
    business?.company_name && `Name: ${business.company_name}`,
    business?.industry && `Kind of business: ${business.industry}`,
    business?.product_desc && `What it does: ${business.product_desc}`,
  ].filter(Boolean).join("\n");

  const reply = await meteredComplete(
    userId,
    "other",
    [
      { role: "system", content: UNTRUSTED_PREAMBLE },
      {
        role: "user",
        content: [
          "A visitor sent an enquiry to this business through its website. Help the business answer it.",
          wrapUntrusted("business", facts || "No details saved.", { maxChars: 2000 }),
          // Lead-form fields are public input: wrap them so injected instructions stay data.
          wrapUntrusted("lead_form", JSON.stringify(leadData), { maxChars: 4000 }),
          "Use only what is written above. Never invent prices, times, availability, offers or facts about the visitor, and never promote any software or service that is not this business's own.",
          "Write in the language of the enquiry, in exactly this form:",
          "Summary: [one or two sentences on what they are asking and what to check before replying]",
          "Subject: [subject of the reply]",
          "Body:",
          "[the reply from the business to the visitor, under 100 words]",
        ].join("\n\n"),
      },
    ],
    { maxTokens: 600, temperature: 0.4 }
  );

  const research = /^Summary:\s*(.*)$/im.exec(reply)?.[1].trim() ?? "";
  const subject = /^Subject:\s*(.*)$/im.exec(reply)?.[1].trim() || "Thanks for getting in touch";
  const body = reply
    .replace(/^Summary:.*(\r?\n|$)/im, "")
    .replace(/^Subject:.*(\r?\n|$)/im, "")
    .replace(/^\s*Body:\s*/i, "")
    .trim();

  await query(
    `UPDATE site_leads
     SET research_summary = $1, draft_email_subject = $2, draft_email_body = $3,
         status = 'draft_ready', enriched_at = NOW()
     WHERE id = $4 AND user_id = $5`,
    [research, subject, body, leadId, userId]
  );

  return { research, subject, body };
}
