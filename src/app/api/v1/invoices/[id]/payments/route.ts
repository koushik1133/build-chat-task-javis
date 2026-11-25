import { getInvoice, recordPayment } from "@/lib/money/invoices";
import { ROUTES } from "@/lib/public-api/registry";
import { op, mustFind } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Names this app gives meaning to (refunds go back through them): a payment taken elsewhere is recorded beside them. */
const RESERVED = new Set(["stripe", "razorpay", "simulated", "deposit", "gift_card", "security_deposit"]);
const providerName = (v: string | undefined): string => {
  const name = v ?? "manual";
  return RESERVED.has(name.toLowerCase()) ? `external_${name.toLowerCase()}` : name;
};

export const POST = op(ROUTES.recordPayment, async ({ principal, params, body }) => {
  const inv = mustFind(await getInvoice(principal.dataId, params.id), "Invoice");
  const res = await recordPayment({
    invoiceId: inv.id,
    provider: providerName(body.provider),
    providerRef: body.reference ?? null,
    amountMinor: body.amount_minor,
    currency: body.currency ?? inv.currency,
    status: "succeeded",
  });
  const after = await getInvoice(principal.dataId, params.id);
  return { data: { invoice: after ?? inv, duplicate: res.duplicate }, status: res.duplicate ? 200 : 201 };
});
