import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { fmtMinorMoney as formatMoney } from "@/lib/money/minor";
import { getCampaign, listCampaigns } from "@/lib/fundraising/campaigns";
import { getDonor, listDonors, segmentCounts } from "@/lib/fundraising/donors";
import { draftAppeal } from "@/lib/fundraising/appeal";
import { DONOR_SEGMENTS } from "@/lib/fundraising/pure";
import { listDonations } from "@/lib/fundraising/store";

/** Fundraising tools: campaign progress and donor summaries (read), AI appeal drafts (draft only, nothing sent). Scoped to ctx.userId (org data id). */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/* ---------- fundraising.campaign_progress ---------- */
const ProgressInput = z.object({ campaign_id: z.string().max(100).optional(), q: z.string().max(100).optional(), limit: z.number().int().min(1).max(20).optional() });
registerTool<z.infer<typeof ProgressInput>>({
  name: "fundraising.campaign_progress",
  module: "fundraising",
  description: "Fundraising campaign progress: amount raised, matched gifts, goal %, donors and gift count. Pass campaign_id for one campaign, or q / nothing to list active campaigns.",
  input: ProgressInput,
  parameters: {
    type: "object",
    properties: {
      campaign_id: { type: "string", description: "One campaign id" },
      q: { type: "string", description: "Search campaign titles" },
      limit: { type: "integer", description: "Max campaigns (default 10)" },
    },
  },
  scope: "read",
  preview: (i) => (i.campaign_id ? `Read campaign ${i.campaign_id}` : "List campaign progress"),
  async run(ctx, input) {
    try {
      const rows = input.campaign_id ? [await getCampaign(ctx.userId, input.campaign_id)].filter((x): x is NonNullable<typeof x> => Boolean(x)) : await listCampaigns(ctx.userId, { status: input.q ? null : "active", q: input.q ?? null, limit: input.limit ?? 10 });
      if (input.campaign_id && rows.length === 0) return fail("Campaign not found");
      const data = rows.map((c) => ({
        id: c.id,
        title: c.title,
        status: c.status,
        goal: formatMoney(c.goal_minor, c.currency),
        raised: formatMoney(c.progress.raised_minor, c.currency),
        matched: formatMoney(c.progress.matched_minor, c.currency),
        total: formatMoney(c.progress.total_minor, c.currency),
        pct: c.progress.pct,
        donors: c.progress.donors,
        gifts: c.progress.gifts,
        ends_at: c.ends_at,
        goal_reached_at: c.goal_reached_at,
      }));
      const head = data[0];
      return { ok: true, summary: rows.length === 1 && head ? `${head.title}: ${head.total} of ${head.goal}${head.pct !== null ? ` (${head.pct}%)` : ""} from ${head.donors} donors` : `${rows.length} campaign${rows.length === 1 ? "" : "s"}`, data: { campaigns: data } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- fundraising.donor_summary ---------- */
const DonorInput = z.object({ contact_id: z.string().max(100).optional(), segment: z.enum(DONOR_SEGMENTS).optional(), q: z.string().max(100).optional(), limit: z.number().int().min(1).max(50).optional() });
registerTool<z.infer<typeof DonorInput>>({
  name: "fundraising.donor_summary",
  module: "fundraising",
  description: "Donor giving summary: lifetime giving, first/last/largest gift, gifts in the last 12 months, recurring status and RFM segment (champion, major, loyal, recurring, new, promising, at_risk, lapsed, one_time). One donor by contact_id (with recent gifts) or a list by segment / name / email.",
  input: DonorInput,
  parameters: {
    type: "object",
    properties: {
      contact_id: { type: "string", description: "The donor's CRM contact id" },
      segment: { type: "string", enum: [...DONOR_SEGMENTS], description: "Filter by segment" },
      q: { type: "string", description: "Name or email" },
      limit: { type: "integer", description: "Max donors (default 20)" },
    },
  },
  scope: "read",
  preview: (i) => (i.contact_id ? `Read donor ${i.contact_id}` : `List donors${i.segment ? ` (${i.segment})` : ""}`),
  async run(ctx, input) {
    try {
      if (input.contact_id) {
        const d = await getDonor(ctx.userId, input.contact_id);
        if (!d) return fail("No giving history for this contact");
        const gifts = await listDonations(ctx.userId, { contactId: input.contact_id, status: "succeeded", limit: 10 });
        return {
          ok: true,
          summary: `${d.name ?? d.email ?? "Donor"}: ${formatMoney(d.lifetime_minor, d.currency)} lifetime over ${d.gift_count} gifts, segment ${d.segment}`,
          data: { donor: d, recent_gifts: gifts.map((g) => ({ id: g.id, date: g.received_at, amount: formatMoney(g.total_minor, g.currency), campaign: g.campaign_title, recurring: Boolean(g.recurring_gift_id) })) },
        };
      }
      const [rows, segments] = await Promise.all([listDonors(ctx.userId, { segment: input.segment ?? null, q: input.q ?? null, limit: input.limit ?? 20 }), segmentCounts(ctx.userId)]);
      return {
        ok: true,
        summary: `${rows.length} donor${rows.length === 1 ? "" : "s"}${input.segment ? ` in ${input.segment}` : ""}`,
        data: { donors: rows.map((d) => ({ contact_id: d.contact_id, name: d.name, email: d.email, lifetime: formatMoney(d.lifetime_minor, d.currency), gifts: d.gift_count, last_gift_at: d.last_gift_at, segment: d.segment, recurring: d.recurring_active })), segments },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- fundraising.draft_appeal ---------- */
const AppealInput = z.object({
  campaign_id: z.string().min(1).max(100),
  audience: z.enum(["all", "lapsed", "major", "recurring", "new"]).optional(),
  channel: z.enum(["email", "sms", "social"]).optional(),
  tone: z.enum(["warm", "urgent", "grateful", "formal"]).optional(),
  notes: z.string().max(1000).optional(),
});
registerTool<z.infer<typeof AppealInput>>({
  name: "fundraising.draft_appeal",
  module: "fundraising",
  description: "Draft a fundraising appeal for a campaign (email, SMS or social post) from its real progress and story. Draft only: nothing is sent or saved; send it through a marketing campaign so consent is checked.",
  input: AppealInput,
  parameters: {
    type: "object",
    properties: {
      campaign_id: { type: "string", description: "Campaign id from fundraising.campaign_progress" },
      audience: { type: "string", enum: ["all", "lapsed", "major", "recurring", "new"], description: "Who it is for" },
      channel: { type: "string", enum: ["email", "sms", "social"], description: "Format (default email)" },
      tone: { type: "string", enum: ["warm", "urgent", "grateful", "formal"], description: "Tone (default warm)" },
      notes: { type: "string", description: "Extra points to include" },
    },
    required: ["campaign_id"],
  },
  scope: "read",
  preview: (i) => `Draft a ${i.channel ?? "email"} appeal for campaign ${i.campaign_id}`,
  async run(ctx, input) {
    try {
      const draft = await draftAppeal(ctx.userId, { campaign_id: input.campaign_id, audience: input.audience ?? "all", channel: input.channel ?? "email", tone: input.tone ?? "warm", notes: input.notes });
      return { ok: true, summary: draft.subject ? `Draft: ${draft.subject}` : "Appeal drafted", data: { draft } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});
