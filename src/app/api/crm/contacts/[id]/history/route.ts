import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { getContact } from "@/lib/crm/contacts";
import { loadContactHistory, totalsOf } from "@/lib/crm/history";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** GET /api/crm/contacts/:id/history — the customer and everything that happened with them. Needs the customers (CRM) area. */
export async function GET(_req: Request, { params }: Ctx) {
  let scope;
  try {
    scope = await requireScope({ area: "crm" });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  if (!id || id.length > 100) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const contact = await getContact(scope.dataId, id);
  if (!contact) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const all = await loadContactHistory(scope.dataId, id);
  // Money and what was quoted or booked belong to the billing and calendar areas: a role without them sees the rest.
  const items = all.filter((i) => {
    if (["quote", "invoice", "order", "sale"].includes(i.kind)) return scope.can("billing") || (i.kind === "sale" && scope.can("pos"));
    if (i.kind === "booking") return scope.can("calendar");
    if (i.kind === "ticket") return scope.can("helpdesk");
    if (i.kind === "enquiry") return scope.can("leads");
    return true;
  });
  return NextResponse.json(
    { contact, history: items, totals: totalsOf(items), can: { quote: scope.can("crm", true) && scope.can("billing", true), booking: scope.can("crm", true) && scope.can("calendar", true), edit: scope.can("crm", true), statement: scope.can("billing", true) } },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}
