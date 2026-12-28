import { randomUUID } from "crypto";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { queryOne } from "@/lib/dsql";
import { parseBody } from "@/lib/money/http";
import { CurrencySchema } from "@/lib/money/items";
import { listDeposits, requestDeposit } from "@/lib/payment-plans/deposits";
import { PayFlexError, payFlexError } from "@/lib/payment-plans/errors";
import { DEPOSIT_STATUSES } from "@/lib/payment-plans/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const sp = req.nextUrl.searchParams;
    const status = sp.get("status");
    return NextResponse.json({ deposits: await listDeposits(scope.dataId, { status: status && (DEPOSIT_STATUSES as readonly string[]).includes(status) ? status : null, contactId: sp.get("contact_id"), limit: 100 }) });
  } catch (err) {
    return payFlexError(err, "payment-plans.deposits.GET");
  }
}

const Body = z
  .object({
    contact_id: z.string().min(1).max(100),
    label: z.string().trim().min(1).max(200),
    amount_minor: z.number().int().min(1).max(1_000_000_000),
    currency: CurrencySchema,
    refundable: z.boolean().default(true),
    invoice_id: z.string().min(1).max(100).nullable().optional(),
  })
  .strict();

/** POST: ask a customer for a deposit. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const b = body.data;
    if (!(await queryOne(`SELECT id FROM crm_contacts WHERE id = $1 AND user_id = $2`, [b.contact_id, scope.dataId]))) throw new PayFlexError("not_found", "Contact not found", 404);
    if (b.invoice_id && !(await queryOne(`SELECT id FROM invoices WHERE id = $1 AND user_id = $2 AND (contact_id IS NULL OR contact_id = $3)`, [b.invoice_id, scope.dataId, b.contact_id]))) throw new PayFlexError("not_found", "Invoice not found", 404);
    const out = await requestDeposit(scope.dataId, {
      dedupeKey: `manual:${randomUUID()}`, sourceKind: "manual", contactId: b.contact_id, invoiceId: b.invoice_id ?? null, label: b.label, createdBy: scope.userId,
      terms: { amount_minor: b.amount_minor, currency: b.currency.toUpperCase(), refundable: b.refundable, cutoff_hours: 0, hold_minutes: 60 },
    });
    await recordAudit(scope, { action: "deposit.request", entity: "deposit", entityId: out.deposit.id, after: { amount_minor: b.amount_minor, currency: b.currency }, req });
    return NextResponse.json({ deposit: out.deposit, url: out.url }, { status: 201 });
  } catch (err) {
    return payFlexError(err, "payment-plans.deposits.POST");
  }
}
