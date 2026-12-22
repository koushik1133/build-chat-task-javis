import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { createInvoice, listInvoices } from "@/lib/money/invoices";
import { capabilities } from "@/lib/payments/resolve";
import { InvoiceBodySchema, errorResponse, parseBody } from "@/lib/money/http";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";

export const runtime = "nodejs";

/**
 * GET /api/invoices?status=
 *   view=picker          only what a drop-down or a label needs (id, number, status, contact)
 *   limit= / cursor=     one page, newest first, with `next_cursor`
 * With neither, the newest 100 in full. All but the picker also say how the workspace can be paid.
 */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing" });
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status") ?? undefined;
    if (sp.get("view") === "picker") {
      const rows = await listInvoices(scope.dataId, { status });
      return NextResponse.json({ invoices: rows.map((i) => ({ id: i.id, number: i.number, status: i.status, contact_name: i.contact_name })) });
    }
    let invoices;
    let paging: { next_cursor: string | null } | undefined;
    if (sp.has("limit") || sp.has("cursor")) {
      const list = parseListParams(req.nextUrl, { limit: 50 });
      if (list.badCursor) return NextResponse.json({ error: "invalid cursor" }, { status: 400 });
      const pg = page(await listInvoices(scope.dataId, { status, cursor: list.cursor, limit: list.limit + 1 }), list.limit, (r) => normaliseCursor(r));
      invoices = pg.data;
      paging = { next_cursor: pg.next_cursor };
    } else {
      invoices = await listInvoices(scope.dataId, { status });
    }
    const pay = await capabilities(scope.dataId);
    return NextResponse.json({ invoices, ...paging, providers: [{ id: pay.provider ?? "none", configured: pay.ready, active: true }], payments: pay });
  } catch (err) {
    return errorResponse(err, "invoices.GET");
  }
}

export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, InvoiceBodySchema);
    if (!body.ok) return body.res;
    const invoice = await createInvoice(scope.dataId, { ...body.data, items: body.data.items ?? [] });
    return NextResponse.json({ invoice }, { status: 201 });
  } catch (err) {
    return errorResponse(err, "invoices.POST");
  }
}
