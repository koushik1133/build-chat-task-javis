import { query, queryOne } from "@/lib/dsql";
import { issueShareToken } from "@/lib/share-tokens";
import { tableExists } from "@/lib/table-exists";
import { listInspections, type InspectionDTO } from "./inspections";
import { leaseDates, listLeases } from "./leasing";
import { listMaintenance } from "./maintenance";
import { listCharges, tenantStatement, type StatementLine } from "./rent";
import { addDays, rentPeriods, ymd } from "./pure";

/** What a tenant sees in the customer portal: their own leases only, no internal notes, costs or approvals. */

export interface PortalRentalCharge { id: string; description: string; due_date: string; amount_minor: number; outstanding_minor: number; status: string; pay_path: string | null }
export interface PortalRental {
  id: string;
  number: string;
  unit_name: string;
  property_name: string;
  status: string;
  start_date: string;
  end_date: string | null;
  notice_by: string | null;
  rent_minor: number;
  frequency: string;
  currency: string;
  deposit_held_minor: number;
  balance_minor: number;
  charges: PortalRentalCharge[];
  statement: StatementLine[];
  /** The next rent bill that will be raised automatically, or null. */
  next_bill: { due_date: string; amount_minor: number } | null;
}
export interface PortalRepair { id: string; title: string; description: string | null; status: string; created_at: string; completed_at: string | null; photos: number }
export interface PortalInspection { id: string; kind: string; unit_name: string; status: string; completed_at: string | null; items: InspectionDTO["items"]; notes: string | null; tenant_signed_at: string | null }
export interface PortalRentalData { leases: PortalRental[]; repairs: PortalRepair[]; inspections: PortalInspection[] }

export async function hasRental(dataId: string, contactId: string): Promise<boolean> {
  if (!(await tableExists("prop_leases"))) return false;
  return Boolean(await queryOne(`SELECT id FROM prop_leases WHERE user_id = $1 AND contact_id = $2 AND status IN ('signed', 'active', 'notice', 'ended') LIMIT 1`, [dataId, contactId]));
}

export async function portalRental(dataId: string, contactId: string): Promise<PortalRentalData> {
  const leases = (await listLeases(dataId, { contactId, limit: 20 })).filter((l) => ["signed", "active", "notice", "ended"].includes(l.status));
  const today = ymd(new Date());
  const out: PortalRental[] = [];
  for (const l of leases) {
    const [charges, st, dep] = await Promise.all([
      listCharges(dataId, { leaseId: l.id, limit: 60 }),
      tenantStatement(dataId, l.id),
      queryOne<{ held: string | null }>(`SELECT SUM(received_minor - released_minor) AS held FROM prop_deposits WHERE user_id = $1 AND ref_kind = 'lease' AND ref_id = $2`, [dataId, l.id]),
    ]);
    const list: PortalRentalCharge[] = [];
    for (const c of charges) {
      if (c.status !== "invoiced" || c.invoice_status === "void") continue;
      const open = c.outstanding_minor > 0 && c.invoice_id;
      list.push({ id: c.id, description: c.description ?? c.kind, due_date: c.due_date, amount_minor: c.amount_minor, outstanding_minor: c.outstanding_minor, status: c.invoice_status ?? c.status, pay_path: open && c.invoice_id ? (await issueShareToken(dataId, "invoice", c.invoice_id, 2)).path : null });
    }
    // Billed periods are already in the charges above; this is the first one still to be raised.
    const billed = new Set(charges.filter((c) => c.kind === "rent").map((c) => c.period_key));
    const next = l.auto_bill && ["active", "notice"].includes(l.status) ? rentPeriods(l, addDays(today, 70)).find((p) => p.due >= today && !billed.has(p.key)) : undefined;
    out.push({
      next_bill: next ? { due_date: next.due, amount_minor: next.amount_minor } : null,
      id: l.id, number: l.number, unit_name: l.unit_name, property_name: l.property_name, status: l.status, start_date: l.start_date, end_date: l.end_date, notice_by: leaseDates(l, today).notice_by, rent_minor: l.rent_minor, frequency: l.frequency, currency: l.currency,
      deposit_held_minor: Math.max(0, Number(dep?.held ?? 0)), balance_minor: st.balance_minor, charges: list, statement: st.lines.slice(-60),
    });
  }
  const repairs = await listMaintenance(dataId, { contactId, limit: 50 });
  const photos = repairs.length ? await query<{ entity_id: string; n: string }>(`SELECT entity_id, COUNT(*) AS n FROM attachments WHERE user_id = $1 AND entity_kind = 'maintenance_request' AND entity_id = ANY($2::text[]) AND deleted_at IS NULL GROUP BY entity_id`, [dataId, repairs.map((r) => r.id)]) : [];
  const inspections = await listInspections(dataId, { contactId });
  return {
    leases: out,
    // "Awaiting approval" is our own step: to the tenant the request is simply open.
    repairs: repairs.map((r) => ({ id: r.id, title: r.title, description: r.description, status: r.status === "awaiting_approval" || r.status === "approved" ? "new" : r.status, created_at: r.created_at, completed_at: r.completed_at, photos: Number(photos.find((p) => p.entity_id === r.id)?.n ?? 0) })),
    inspections: inspections.map((n) => ({ id: n.id, kind: n.kind, unit_name: n.unit_name, status: n.status, completed_at: n.completed_at, items: n.items.map((i) => ({ area: i.area, condition: i.condition, note: i.note ?? null, photo_ids: [] })), notes: n.notes, tenant_signed_at: n.tenant_signature?.at ?? null })),
  };
}
