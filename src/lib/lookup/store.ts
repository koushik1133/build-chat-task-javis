import { query } from "@/lib/dsql";
import type { Area } from "@/lib/auth/roles";
import { likeContains } from "@/lib/like";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { LookupItem, LookupKind } from "./kinds";

/**
 * The few words a person needs to pick one thing from a list, instead of pasting its id. Every query is keyed by the
 * workspace; each kind needs view access to its own area.
 */

interface Source {
  area: Area;
  /** Selects id, title and any of a, b, minor, currency, at. `$1` is the workspace. */
  from: string;
  where: string;
  id: string;
  search: string[];
  order: string;
}

const CONTACT_JOIN = (t: string) => `LEFT JOIN crm_contacts c ON c.id::text = ${t}.contact_id AND c.user_id = ${t}.user_id`;

const SOURCES: Record<LookupKind, Source> = {
  contact: {
    area: "crm",
    from: `SELECT c.id::text AS id, c.full_name AS title, c.email AS a, COALESCE(c.phone, c.company) AS b FROM crm_contacts c`,
    where: "c.user_id = $1 AND c.deleted_at IS NULL",
    id: "c.id::text",
    search: ["c.full_name", "c.email", "c.company", "c.phone"],
    order: "c.created_at DESC",
  },
  task: {
    area: "tasks",
    from: `SELECT t.id::text AS id, t.title AS title, CASE WHEN t.done THEN 'Done' ELSE 'Open' END AS a, t.due_at AS at FROM tasks t`,
    where: "t.user_id = $1 AND t.deleted_at IS NULL",
    id: "t.id::text",
    search: ["t.title"],
    order: "t.created_at DESC",
  },
  quote: {
    area: "billing",
    from: `SELECT q.id AS id, q.number AS title, c.full_name AS a, q.status AS b, q.total_minor AS minor, q.currency AS currency, q.created_at AS at FROM quotes q ${CONTACT_JOIN("q")}`,
    where: "q.user_id = $1",
    id: "q.id",
    search: ["q.number", "c.full_name"],
    order: "q.created_at DESC",
  },
  invoice: {
    area: "billing",
    from: `SELECT i.id AS id, i.number AS title, c.full_name AS a, i.status AS b, i.total_minor AS minor, i.currency AS currency, i.created_at AS at FROM invoices i ${CONTACT_JOIN("i")}`,
    where: "i.user_id = $1",
    id: "i.id",
    search: ["i.number", "c.full_name"],
    order: "i.created_at DESC",
  },
  booking: {
    area: "calendar",
    from: `SELECT b.id AS id, b.name AS title, t.name AS a, NULLIF(b.status, 'confirmed') AS b, b.starts_at AS at FROM bookings b LEFT JOIN booking_types t ON t.id = b.booking_type_id AND t.user_id = b.user_id`,
    where: "b.user_id = $1",
    id: "b.id",
    search: ["b.name", "b.email", "t.name"],
    order: "b.starts_at DESC",
  },
  service_job: {
    area: "calendar",
    from: `SELECT j.id AS id, j.number || ' · ' || j.title AS title, c.full_name AS a, j.status AS b, j.scheduled_start AS at FROM service_jobs j ${CONTACT_JOIN("j")}`,
    where: "j.user_id = $1",
    id: "j.id",
    search: ["j.number", "j.title", "c.full_name"],
    order: "j.created_at DESC",
  },
  record: {
    area: "crm",
    from: `SELECT r.id AS id, r.title AS title, t.name AS a FROM records r LEFT JOIN record_types t ON t.id = r.type_id AND t.user_id = r.user_id`,
    where: "r.user_id = $1 AND r.deleted_at IS NULL",
    id: "r.id",
    search: ["r.title"],
    order: "r.updated_at DESC",
  },
  product: {
    area: "billing",
    from: `SELECT p.id AS id, p.name AS title, p.sku AS a, p.unit_price_minor AS minor, p.currency AS currency FROM products p`,
    where: "p.user_id = $1 AND p.deleted_at IS NULL",
    id: "p.id",
    search: ["p.name", "p.sku"],
    order: "p.name ASC",
  },
  expense: {
    area: "billing",
    from: `SELECT e.id AS id, COALESCE(e.vendor, e.description, e.category) AS title, e.category AS a, e.amount_minor AS minor, e.currency AS currency, e.spent_at AS at FROM expenses e`,
    where: "e.user_id = $1",
    id: "e.id",
    search: ["e.vendor", "e.description", "e.category"],
    order: "e.spent_at DESC",
  },
  supplier: {
    area: "billing",
    from: `SELECT s.id AS id, s.name AS title, s.email AS a FROM suppliers s`,
    where: "s.user_id = $1 AND s.deleted_at IS NULL",
    id: "s.id",
    search: ["s.name", "s.email"],
    order: "s.name ASC",
  },
  bill: {
    area: "billing",
    from: `SELECT b.id AS id, b.number AS title, s.name AS a, b.status AS b, b.total_minor AS minor, b.currency AS currency, b.created_at AS at FROM supplier_bills b LEFT JOIN suppliers s ON s.id = b.supplier_id AND s.user_id = b.user_id`,
    where: "b.user_id = $1",
    id: "b.id",
    search: ["b.number", "b.supplier_ref", "s.name"],
    order: "b.created_at DESC",
  },
  payment: {
    area: "billing",
    from: `SELECT p.id AS id, 'Payment for ' || i.number AS title, c.full_name AS a, p.amount_minor AS minor, p.currency AS currency, p.created_at AS at FROM invoice_payments p JOIN invoices i ON i.id = p.invoice_id ${CONTACT_JOIN("i")}`,
    where: "i.user_id = $1 AND p.status = 'succeeded'",
    id: "p.id",
    search: ["i.number", "c.full_name"],
    order: "p.created_at DESC",
  },
  bill_payment: {
    area: "billing",
    from: `SELECT p.id AS id, 'Payment for ' || b.number AS title, s.name AS a, p.amount_minor AS minor, p.currency AS currency, p.paid_at AS at FROM bill_payments p JOIN supplier_bills b ON b.id = p.bill_id AND b.user_id = p.user_id LEFT JOIN suppliers s ON s.id = b.supplier_id AND s.user_id = b.user_id`,
    where: "p.user_id = $1",
    id: "p.id",
    search: ["b.number", "s.name"],
    order: "p.paid_at DESC",
  },
  schedule: {
    area: "billing",
    from: `SELECT s.id AS id, s.name AS title, c.full_name AS a, s.status AS b FROM invoice_schedules s ${CONTACT_JOIN("s")}`,
    where: "s.user_id = $1",
    id: "s.id",
    search: ["s.name", "c.full_name"],
    order: "s.created_at DESC",
  },
  membership: {
    area: "billing",
    from: `SELECT m.id AS id, COALESCE(c.full_name, 'Member') AS title, p.name AS a, m.status AS b FROM customer_subscriptions m ${CONTACT_JOIN("m")} LEFT JOIN membership_plans p ON p.id = m.plan_id AND p.user_id = m.user_id`,
    where: "m.user_id = $1",
    id: "m.id",
    search: ["c.full_name", "p.name"],
    order: "m.start_at DESC",
  },
};

export const lookupArea = (kind: LookupKind): Area => SOURCES[kind].area;

interface Row {
  id: string;
  title: string | null;
  a?: string | null;
  b?: string | null;
  minor?: string | number | null;
  currency?: string | null;
  at?: string | Date | null;
}

const words = (v: string) => v.replace(/_/g, " ");

function toItem(r: Row): LookupItem {
  const money = r.minor != null && r.currency ? fmtMinorMoney(Number(r.minor), r.currency) : null;
  const detail = [r.a, r.b ? words(r.b) : null, money].filter(Boolean).join(" · ");
  const at = r.at ? new Date(r.at) : null;
  return { id: r.id, title: r.title?.trim() || "Untitled", detail: detail || null, at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null };
}

/** The newest matches for what was typed, or the named items when `ids` is given. */
export async function lookupItems(dataId: string, kind: LookupKind, opts: { q?: string | null; ids?: string[]; limit?: number } = {}): Promise<LookupItem[]> {
  const src = SOURCES[kind];
  const params: unknown[] = [dataId];
  let where = src.where;
  let limit = Math.min(Math.max(opts.limit ?? 8, 1), 20);
  // A product with options is not something to pick (its choices are), but one already referred to still shows its name.
  if (kind === "product" && !opts.ids) where += " AND p.options IS NULL";
  if (opts.ids) {
    const ids = opts.ids.filter(Boolean).slice(0, 100);
    if (ids.length === 0) return [];
    params.push(ids);
    where += ` AND ${src.id} = ANY($${params.length}::text[])`;
    limit = ids.length;
  } else if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim().slice(0, 100)));
    where += ` AND (${src.search.map((c) => `${c} ILIKE $${params.length}`).join(" OR ")})`;
  }
  params.push(limit);
  const rows = await query<Row>(`${src.from} WHERE ${where} ORDER BY ${src.order} LIMIT $${params.length}`, params);
  return rows.map(toItem);
}
