import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { parseBody, posError, posScope, posWriteLimit, NO_STORE } from "@/lib/pos/http";
import { createPosCustomer, searchPosCustomers } from "@/lib/pos/customers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/pos/customers?q= — contacts with loyalty points and store credit. */
export async function GET(req: NextRequest) {
  try {
    const scope = await posScope(false);
    return NextResponse.json({ customers: await searchPosCustomers(scope.dataId, req.nextUrl.searchParams.get("q") ?? "") }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.customers.GET");
  }
}

const Body = z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().max(320).optional(), phone: z.string().trim().max(40).optional() }).strict();

/** POST — quick-create a customer at the till. */
export async function POST(req: NextRequest) {
  try {
    const scope = await posScope(true);
    const limited = await posWriteLimit(scope, "customers", 30);
    if (limited) return limited;
    const body = await parseBody(req, Body, 2_000);
    if (!body.ok) return body.res;
    return NextResponse.json({ customer: await createPosCustomer(scope.dataId, body.data) }, { status: 201 });
  } catch (err) {
    return posError(err, "pos.customers.POST");
  }
}
