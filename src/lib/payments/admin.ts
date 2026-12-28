import { NextResponse } from "next/server";
import { requireScope, type Scope } from "@/lib/auth/scope";
import { accountErrorResponse } from "@/lib/security/http";
import { PaymentAccountError } from "./accounts";
import { HoldError } from "./holds";

/** Payment accounts decide where the workspace's money goes: owner or admin only, read included. */
export async function requirePaymentAdmin(edit: boolean): Promise<Scope> {
  const scope = await requireScope({ area: "settings", edit });
  if (scope.role !== "owner" && scope.role !== "admin") throw new PaymentAccountError("forbidden", "Only an owner or admin can manage payment accounts.", 403);
  return scope;
}

export function paymentErrorResponse(err: unknown, log: string): NextResponse {
  if (err instanceof PaymentAccountError || err instanceof HoldError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status, headers: { "cache-control": "no-store" } });
  return accountErrorResponse(err, log);
}
