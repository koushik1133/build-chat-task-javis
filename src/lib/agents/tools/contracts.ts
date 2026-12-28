import { z } from "zod";
import { registerTool } from "@/lib/agents/registry";
import type { ToolResult } from "@/lib/agents/types";
import { listContracts, upcomingRenewals, createContract } from "@/lib/contracts/store";
import { listContractTemplates } from "@/lib/contracts/clauses";
import { generateDocument } from "@/lib/contracts/lifecycle";
import { extractTerms } from "@/lib/contracts/ai";
import { isIsoDate } from "@/lib/contracts/pure";
import { CONTRACT_STATUSES, CONTRACT_TYPES, COUNTERPARTY_KINDS, type ContractDTO } from "@/lib/contracts/types";

/** Contract tools: search, upcoming renewals, term extraction (untrusted text), create from a template (approval). Scoped to ctx.userId (org data id). */

function fail(error: string): ToolResult {
  return { ok: false, summary: error, error };
}
const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

function brief(c: ContractDTO) {
  return {
    id: c.id,
    number: c.number,
    title: c.title,
    type: c.contract_type,
    status: c.status,
    counterparty: c.counterparty_name,
    counterparty_kind: c.counterparty_kind,
    value_minor: c.value_minor,
    currency: c.currency,
    start_date: c.start_date,
    end_date: c.end_date,
    auto_renew: c.auto_renew,
    notice_deadline: c.notice_deadline,
  };
}

/* ---------- contracts.search ---------- */
const SearchInput = z.object({
  q: z.string().max(200).optional(),
  status: z.enum(CONTRACT_STATUSES).optional(),
  type: z.enum(CONTRACT_TYPES).optional(),
  counterparty_kind: z.enum(COUNTERPARTY_KINDS).optional(),
  limit: z.number().int().min(1).max(50).optional(),
});
type SearchInputT = z.infer<typeof SearchInput>;

registerTool<SearchInputT>({
  name: "contracts.search",
  module: "contracts",
  description: "Search the contract repository by number, title or counterparty, optionally filtered by status, type or counterparty kind.",
  input: SearchInput,
  parameters: {
    type: "object",
    properties: {
      q: { type: "string", description: "Free text (number, title, counterparty)" },
      status: { type: "string", enum: [...CONTRACT_STATUSES] },
      type: { type: "string", enum: [...CONTRACT_TYPES] },
      counterparty_kind: { type: "string", enum: [...COUNTERPARTY_KINDS] },
      limit: { type: "number", description: "Max results (default 20)" },
    },
  },
  scope: "read",
  async run(ctx, input) {
    try {
      const rows = await listContracts(ctx.userId, { q: input.q ?? null, status: input.status ?? null, type: input.type ?? null, counterparty_kind: input.counterparty_kind ?? null, limit: input.limit ?? 20 });
      return { ok: true, summary: `${rows.length} contract${rows.length === 1 ? "" : "s"} found`, data: { contracts: rows.map(brief), href: "/contracts" } };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- contracts.upcoming_renewals ---------- */
const RenewalsInput = z.object({ days: z.number().int().min(1).max(365).optional() });
type RenewalsInputT = z.infer<typeof RenewalsInput>;

registerTool<RenewalsInputT>({
  name: "contracts.upcoming_renewals",
  module: "contracts",
  description: "Contracts in force whose term ends within the next N days (default 90), soonest first, with the notice deadline and days remaining.",
  input: RenewalsInput,
  parameters: { type: "object", properties: { days: { type: "number", description: "Look-ahead window in days (default 90)" } } },
  scope: "read",
  async run(ctx, input) {
    try {
      const rows = await upcomingRenewals(ctx.userId, input.days ?? 90);
      return {
        ok: true,
        summary: rows.length ? `${rows.length} contract${rows.length === 1 ? "" : "s"} ending in the next ${input.days ?? 90} days` : "No contracts end in that window",
        data: { renewals: rows.map((r) => ({ ...brief(r), days_to_end: r.days_to_end, days_to_notice: r.days_to_notice })), href: "/contracts?tab=renewals" },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- contracts.extract_terms ---------- */
const ExtractInput = z.object({ text: z.string().max(200_000).optional(), attachment_id: z.string().max(100).optional() });
type ExtractInputT = z.infer<typeof ExtractInput>;

registerTool<ExtractInputT>({
  name: "contracts.extract_terms",
  module: "contracts",
  description:
    "Suggest key terms (dates, value, renewal, notice, governing law), obligations and notable clauses from a third-party contract's text or an uploaded PDF/DOCX attachment. Returns suggestions only — nothing is saved; a human must confirm them.",
  input: ExtractInput,
  parameters: {
    type: "object",
    properties: {
      text: { type: "string", description: "Contract text (pasted)" },
      attachment_id: { type: "string", description: "Uploaded PDF / DOCX / text attachment id" },
    },
  },
  scope: "read",
  untrustedOutput: true,
  async run(ctx, input) {
    if (!input.text?.trim() && !input.attachment_id) return fail("Provide text or attachment_id");
    try {
      // A contract tool reads CRM-area files only: never employee documents, CVs or expense receipts.
      const out = await extractTerms(ctx.userId, input, (area) => area === "crm");
      return { ok: true, summary: `Extracted ${Object.keys(out.fields).length} fields, ${out.obligations.length} obligations, ${out.clauses.length} clauses (needs human confirmation)`, data: out };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});

/* ---------- contracts.create_from_template ---------- */
const CreateInput = z.object({
  template: z.string().min(1).max(120).describe("Contract template id or name"),
  title: z.string().min(1).max(200),
  counterparty_kind: z.enum(COUNTERPARTY_KINDS),
  counterparty_id: z.string().max(100).optional(),
  counterparty_name: z.string().max(200).optional(),
  counterparty_email: z.string().email().max(320).optional(),
  value_minor: z.number().int().min(0).optional(),
  currency: z.string().regex(/^[A-Za-z]{3}$/).optional(),
  start_date: z.string().refine(isIsoDate, "YYYY-MM-DD").optional(),
  term_months: z.number().int().min(1).max(240).optional(),
  auto_renew: z.boolean().optional(),
  renewal_term_months: z.number().int().min(1).max(120).optional(),
  notice_period_days: z.number().int().min(0).max(730).optional(),
  governing_law: z.string().max(120).optional(),
  merge_data: z.record(z.string().max(60), z.string().max(20_000)).optional(),
});
type CreateInputT = z.infer<typeof CreateInput>;

registerTool<CreateInputT>({
  name: "contracts.create_from_template",
  module: "contracts",
  description: "Create a draft contract and assemble its document from a contract template (clause library + merge fields). Nothing is sent: the draft still goes through internal approval before e-signature.",
  input: CreateInput,
  parameters: {
    type: "object",
    properties: {
      template: { type: "string", description: "Contract template id or name" },
      title: { type: "string" },
      counterparty_kind: { type: "string", enum: [...COUNTERPARTY_KINDS] },
      counterparty_id: { type: "string", description: "CRM contact (customer/partner), supplier or staff id" },
      counterparty_name: { type: "string" },
      counterparty_email: { type: "string" },
      value_minor: { type: "number", description: "Total value in minor units" },
      currency: { type: "string" },
      start_date: { type: "string", description: "YYYY-MM-DD" },
      term_months: { type: "number" },
      auto_renew: { type: "boolean" },
      renewal_term_months: { type: "number" },
      notice_period_days: { type: "number" },
      governing_law: { type: "string" },
      merge_data: { type: "object", description: "Custom merge values keyed by field key" },
    },
    required: ["template", "title", "counterparty_kind"],
  },
  scope: "write",
  requiresApproval: true,
  preview: (i) => `Create draft contract "${i.title}" (${i.counterparty_kind}${i.counterparty_name ? ` ${i.counterparty_name}` : ""}) from template "${i.template}"`,
  async run(ctx, input) {
    try {
      const templates = await listContractTemplates(ctx.userId);
      const needle = input.template.trim().toLowerCase();
      const template = templates.find((t) => t.id === input.template) ?? templates.find((t) => t.name.toLowerCase() === needle) ?? templates.find((t) => t.name.toLowerCase().includes(needle));
      if (!template) return fail(`No contract template matches "${input.template}". Available: ${templates.map((t) => t.name).join(", ") || "none (create one under Contracts → Templates)"}`);
      const contract = await createContract(
        ctx.userId,
        {
          title: input.title,
          counterparty_kind: input.counterparty_kind,
          counterparty_id: input.counterparty_id ?? null,
          counterparty_name: input.counterparty_name ?? null,
          counterparty_email: input.counterparty_email ?? null,
          contract_type: template.contract_type,
          value_minor: input.value_minor,
          currency: input.currency?.toUpperCase(),
          start_date: input.start_date ?? null,
          term_months: input.term_months ?? null,
          auto_renew: input.auto_renew,
          renewal_term_months: input.renewal_term_months ?? null,
          notice_period_days: input.notice_period_days ?? null,
          governing_law: input.governing_law ?? null,
        },
        null,
        { template_id: template.id }
      );
      const gen = await generateDocument(ctx.userId, contract.id, template.id, { merge_data: input.merge_data }, null);
      return {
        ok: true,
        summary: `Created draft ${gen.contract.number} "${gen.contract.title}"${gen.missing_merge.length ? `; blank merge fields: ${gen.missing_merge.join(", ")}` : ""}`,
        data: { contract: brief(gen.contract), document_id: gen.document_id, blank_fields: gen.missing_merge, href: `/contracts?id=${contract.id}` },
      };
    } catch (err) {
      return fail(errMsg(err));
    }
  },
});
