import { NextResponse } from "next/server";
import { query } from "@/lib/dsql";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { parseLeadData } from "@/lib/leads/parse";

export const dynamic = "force-dynamic";

interface LeadRow {
  id: string;
  site_id: string;
  data: string | null;
  status: string | null;
  research_summary: string | null;
  draft_email_subject: string | null;
  draft_email_body: string | null;
  created_at: string | Date;
  sent_at: string | Date | null;
  enriched_at: string | Date | null;
  contact_id?: string | null;
}

const COLS = "id, site_id, data, status, research_summary, draft_email_subject, draft_email_body, created_at, sent_at, enriched_at";
const iso = (v: string | Date | null): string | null => (v === null ? null : v instanceof Date ? v.toISOString() : String(v));

/**
 * GET /api/leads/inbox — the lead inbox: each enquiry read into name, email, phone and message, with the customer
 * record it is (or could be) tied to. Same permission as the old list: view the leads area.
 */
export async function GET() {
  let scope;
  try {
    scope = await requireScope({ area: "leads" });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // `contact_id` comes with aws/phase15/leads.sql; the inbox keeps working before it is applied.
  let rows: LeadRow[];
  try {
    rows = await query<LeadRow>(`SELECT ${COLS}, contact_id FROM site_leads WHERE user_id = $1 ORDER BY created_at DESC LIMIT 300`, [scope.dataId]);
  } catch {
    rows = await query<LeadRow>(`SELECT ${COLS} FROM site_leads WHERE user_id = $1 ORDER BY created_at DESC LIMIT 300`, [scope.dataId]);
  }

  const parsed = rows.map((r) => ({ row: r, fields: parseLeadData(r.data) }));

  // Customer records: the one the enquiry was turned into, or one that already has the same email.
  const canSeeCustomers = scope.can("crm");
  const byId = new Map<string, { id: string; full_name: string; lifecycle: string }>();
  const byEmail = new Map<string, { id: string; full_name: string; lifecycle: string }>();
  if (canSeeCustomers) {
    const ids = Array.from(new Set(parsed.map((p) => p.row.contact_id).filter((x): x is string => Boolean(x))));
    const emails = Array.from(new Set(parsed.map((p) => p.fields.email).filter((x): x is string => Boolean(x))));
    if (ids.length) {
      for (const c of await query<{ id: string; full_name: string; lifecycle: string }>(`SELECT id, full_name, lifecycle FROM crm_contacts WHERE user_id = $1 AND id = ANY($2::text[])`, [scope.dataId, ids]).catch(() => [])) byId.set(c.id, c);
    }
    if (emails.length) {
      for (const c of await query<{ id: string; full_name: string; lifecycle: string; email: string }>(`SELECT id, full_name, lifecycle, lower(email) AS email FROM crm_contacts WHERE user_id = $1 AND lower(email) = ANY($2::text[])`, [scope.dataId, emails]).catch(() => [])) {
        if (!byEmail.has(c.email)) byEmail.set(c.email, c);
      }
    }
  }

  const leads = parsed.map(({ row, fields }) => {
    const contact = (row.contact_id ? byId.get(row.contact_id) : undefined) ?? (fields.email ? byEmail.get(fields.email) : undefined) ?? null;
    return {
      id: row.id,
      site_id: row.site_id,
      status: row.status ?? "new",
      fields,
      research_summary: row.research_summary,
      draft_email_subject: row.draft_email_subject,
      draft_email_body: row.draft_email_body,
      created_at: iso(row.created_at),
      sent_at: iso(row.sent_at),
      enriched_at: iso(row.enriched_at),
      /** The customer record this enquiry is tied to (null when there is none yet). */
      contact,
    };
  });

  // What this person may do from here, so the screen offers only buttons that will work.
  const can = { reply: scope.can("leads", true), customer: scope.can("leads", true) && scope.can("crm", true), quote: scope.can("leads", true) && scope.can("crm", true) && scope.can("billing", true), booking: scope.can("leads", true) && scope.can("crm", true) && scope.can("calendar", true), customers: canSeeCustomers };
  return NextResponse.json({ leads, can }, { headers: { "Cache-Control": "private, no-store" } });
}
