import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { page } from "@/lib/public-api/pagination";
import { listPlans } from "@/lib/payment-plans/plans";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.listPaymentPlans, async ({ principal, query, list }) => {
  const rows = await listPlans(principal.dataId, { status: query.status ?? null, contactId: query.contact_id ?? null, invoiceId: query.invoice_id ?? null, cursor: list.cursor, limit: list.limit + 1 });
  const p = page(rows, list.limit, (r) => ({ created_at: r.created_at, id: r.id }));
  return { data: p.data, meta: { next_cursor: p.next_cursor } };
});
