import { query } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";

/**
 * One customer's history: what they asked, were quoted, booked, bought and paid, newest first.
 * Every source is optional (a module the workspace never set up has no table) and a failing source is skipped, so the
 * record always opens. All reads are scoped by the workspace id and the contact id together.
 */

export type HistoryKind = "enquiry" | "form" | "note" | "quote" | "invoice" | "booking" | "order" | "sale" | "ticket";

export interface HistoryItem {
  kind: HistoryKind;
  id: string;
  /** ISO instant the event happened. */
  at: string;
  title: string;
  detail: string | null;
  href: string | null;
  /** Minor units and currency, for quotes, invoices, orders and sales. */
  amount_minor?: number | null;
  currency?: string | null;
}

const toIso = (v: string | Date | null | undefined): string | null => {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Newest first, one row per (kind, id), at most `limit` rows. Pure. */
export function mergeHistory(parts: ReadonlyArray<ReadonlyArray<HistoryItem>>, limit = 80): HistoryItem[] {
  const seen = new Set<string>();
  const all: HistoryItem[] = [];
  for (const p of parts) for (const i of p) {
    const key = `${i.kind}:${i.id}`;
    if (seen.has(key) || !i.at) continue;
    seen.add(key);
    all.push(i);
  }
  return all.sort((a, b) => b.at.localeCompare(a.at) || a.kind.localeCompare(b.kind)).slice(0, Math.max(1, limit));
}

export interface HistoryTotals {
  /** Money paid by this customer across paid invoices and till sales, per currency (minor units). */
  paid: Record<string, number>;
  quotes: number;
  invoices: number;
  bookings: number;
}

/** What the customer has been worth so far, from the history rows themselves. Pure. */
export function totalsOf(items: ReadonlyArray<HistoryItem>): HistoryTotals {
  const t: HistoryTotals = { paid: {}, quotes: 0, invoices: 0, bookings: 0 };
  for (const i of items) {
    if (i.kind === "quote") t.quotes++;
    else if (i.kind === "invoice") t.invoices++;
    else if (i.kind === "booking") t.bookings++;
    if ((i.kind === "sale" || i.kind === "invoice") && i.amount_minor && i.detail?.startsWith("Paid")) {
      const c = i.currency ?? "USD";
      t.paid[c] = (t.paid[c] ?? 0) + i.amount_minor;
    }
  }
  return t;
}

type Source = { name: string; table: string; load: () => Promise<HistoryItem[]> };

export async function loadContactHistory(dataId: string, contactId: string, opts: { limitPerSource?: number } = {}): Promise<HistoryItem[]> {
  const n = Math.min(Math.max(opts.limitPerSource ?? 25, 1), 100);
  const p = [dataId, contactId, n];
  const sources: Source[] = [
    {
      name: "activities", table: "crm_activities",
      load: async () => (await query<{ id: string; type: string; title: string; body: string | null; created_at: string | Date }>(`SELECT id, type, title, body, created_at FROM crm_activities WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT $3`, p))
        .map((r) => ({ kind: "note" as const, id: r.id, at: toIso(r.created_at) ?? "", title: r.title, detail: r.body ? r.body.slice(0, 200) : r.type, href: null })),
    },
    {
      name: "quotes", table: "quotes",
      load: async () => (await query<{ id: string; number: string; status: string; total_minor: string | number; currency: string; created_at: string | Date }>(`SELECT id, number, status, total_minor, currency, created_at FROM quotes WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT $3`, p))
        .map((r) => ({ kind: "quote" as const, id: r.id, at: toIso(r.created_at) ?? "", title: `Quote ${r.number}`, detail: r.status, href: "/billing", amount_minor: Number(r.total_minor), currency: r.currency })),
    },
    {
      name: "invoices", table: "invoices",
      load: async () => (await query<{ id: string; number: string; status: string; total_minor: string | number; paid_minor: string | number | null; currency: string; created_at: string | Date }>(`SELECT id, number, status, total_minor, paid_minor, currency, created_at FROM invoices WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT $3`, p))
        .map((r) => ({ kind: "invoice" as const, id: r.id, at: toIso(r.created_at) ?? "", title: `Invoice ${r.number}`, detail: Number(r.paid_minor ?? 0) > 0 ? `Paid in part or full (${r.status})` : r.status, href: `/billing?invoice=${encodeURIComponent(r.id)}`, amount_minor: Number(r.paid_minor ?? 0) > 0 ? Number(r.paid_minor) : Number(r.total_minor), currency: r.currency })),
    },
    {
      name: "bookings", table: "bookings",
      load: async () => (await query<{ id: string; name: string; status: string; starts_at: string | Date; type_name: string | null }>(`SELECT b.id, b.name, b.status, b.starts_at, t.name AS type_name FROM bookings b LEFT JOIN booking_types t ON t.id = b.booking_type_id AND t.user_id = b.user_id WHERE b.user_id = $1 AND b.contact_id = $2 ORDER BY b.starts_at DESC LIMIT $3`, p))
        .map((r) => ({ kind: "booking" as const, id: r.id, at: toIso(r.starts_at) ?? "", title: r.type_name ?? "Booking", detail: r.status, href: "/calendar" })),
    },
    {
      name: "orders", table: "orders",
      load: async () => (await query<{ id: string; number: string; status: string; total_minor: string | number; currency: string; created_at: string | Date; channel: string | null }>(`SELECT id, number, status, total_minor, currency, created_at, channel FROM orders WHERE user_id = $1 AND contact_id = $2 AND COALESCE(channel, 'shop') <> 'pos' ORDER BY created_at DESC LIMIT $3`, p))
        .map((r) => ({ kind: "order" as const, id: r.id, at: toIso(r.created_at) ?? "", title: `Order ${r.number}`, detail: r.status, href: "/orders", amount_minor: Number(r.total_minor), currency: r.currency })),
    },
    {
      name: "sales", table: "pos_sales",
      load: async () => (await query<{ id: string; number: string | null; status: string; total_minor: string | number; refunded_minor: string | number | null; currency: string; at: string | Date }>(`SELECT id, number, status, total_minor, refunded_minor, currency, COALESCE(completed_at, created_at) AS at FROM pos_sales WHERE user_id = $1 AND contact_id = $2 AND status IN ('completed', 'refunded', 'partially_refunded') ORDER BY COALESCE(completed_at, created_at) DESC LIMIT $3`, p))
        .map((r) => ({ kind: "sale" as const, id: r.id, at: toIso(r.at) ?? "", title: `Sale ${r.number ?? ""}`.trim(), detail: `Paid at the till${r.status === "completed" ? "" : ` (${r.status.replace("_", " ")})`}`, href: "/pos", amount_minor: Math.max(0, Number(r.total_minor) - Number(r.refunded_minor ?? 0)), currency: r.currency })),
    },
    {
      name: "tickets", table: "tickets",
      load: async () => (await query<{ id: string; number: number; subject: string; status: string; created_at: string | Date }>(`SELECT id, number, subject, status, created_at FROM tickets WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT $3`, p))
        .map((r) => ({ kind: "ticket" as const, id: r.id, at: toIso(r.created_at) ?? "", title: `Ticket #${r.number}: ${r.subject}`, detail: r.status, href: `/helpdesk?ticket=${encodeURIComponent(r.id)}` })),
    },
    {
      name: "forms", table: "form_submissions",
      load: async () => (await query<{ id: string; created_at: string | Date; status: string }>(`SELECT id, created_at, status FROM form_submissions WHERE user_id = $1 AND contact_id = $2 AND status <> 'spam' ORDER BY created_at DESC LIMIT $3`, p))
        .map((r) => ({ kind: "form" as const, id: r.id, at: toIso(r.created_at) ?? "", title: "Filled in a form", detail: r.status, href: null })),
    },
    {
      name: "enquiries", table: "site_leads",
      // Website enquiries that were turned into this customer (the link column arrives with aws/phase15/leads.sql).
      load: async () => (await query<{ id: string; data: string | null; created_at: string | Date }>(`SELECT id, data, created_at FROM site_leads WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT $3`, p))
        .map((r) => {
          let msg = "";
          try {
            const d = JSON.parse(r.data ?? "{}") as Record<string, unknown>;
            msg = typeof d.message === "string" ? d.message : "";
          } catch {
            /* unreadable enquiry */
          }
          return { kind: "enquiry" as const, id: r.id, at: toIso(r.created_at) ?? "", title: "Website enquiry", detail: msg ? msg.slice(0, 200) : null, href: `/leads?lead=${encodeURIComponent(r.id)}` };
        }),
    },
  ];

  const parts = await Promise.all(
    sources.map(async (s) => {
      try {
        if (!(await tableExists(s.table))) return [];
        return await s.load();
      } catch (err) {
        console.warn(`[crm/history] ${s.name} failed:`, err instanceof Error ? err.message : err);
        return [];
      }
    })
  );
  return mergeHistory(parts);
}
