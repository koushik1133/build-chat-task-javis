import { z } from "zod";
import { capabilities } from "@/lib/payments/resolve";
import { issueShareToken } from "@/lib/share-tokens";
import { tableExists } from "@/lib/table-exists";
import { listMethods, removeMethod, type SavedMethodDTO } from "./cards";
import { listDeposits, type DepositDTO } from "./deposits";
import { PayFlexError } from "./errors";
import { getPlan, listPlans, nextPayUrl, payOffPlan, type PlanDTO } from "./plans";

/** Portal view of deposits, payment plans and saved cards. Everything is scoped to (org, contact) from the portal token. */

export interface PortalPayments {
  deposits: Array<Pick<DepositDTO, "id" | "label" | "amount_minor" | "applied_minor" | "refunded_minor" | "currency" | "status" | "refundable" | "cutoff_hours" | "created_at"> & { path: string | null }>;
  plans: Array<Pick<PlanDTO, "id" | "invoice_number" | "status" | "total_minor" | "paid_minor" | "remaining_minor" | "currency" | "autopay" | "instalments"> & { path: string | null }>;
  cards: Array<Pick<SavedMethodDTO, "id" | "label" | "status" | "purpose" | "currency" | "max_charge_minor" | "charged_minor" | "consent_text"> & { path: string | null }>;
  simulated: boolean;
  /** The business can take online payments right now. */
  online: boolean;
}

export async function hasPortalPayments(dataId: string, contactId: string): Promise<boolean> {
  if (!(await tableExists("deposits"))) return false;
  const p = await portalPayments(dataId, contactId, { links: false });
  return p.deposits.length + p.plans.length + p.cards.length > 0;
}

export async function portalPayments(dataId: string, contactId: string, opts: { links?: boolean } = {}): Promise<PortalPayments> {
  const pay = await capabilities(dataId);
  const simulated = pay.simulated;
  const online = pay.checkout.supported;
  if (!(await tableExists("deposits"))) return { deposits: [], plans: [], cards: [], simulated, online };
  const [deposits, plans, cards] = await Promise.all([
    listDeposits(dataId, { contactId, limit: 20 }),
    listPlans(dataId, { contactId, limit: 20 }),
    listMethods(dataId, { contactId, limit: 20 }),
  ]);
  const link = async (kind: "deposit" | "payment_plan" | "card_request", id: string, want: boolean): Promise<string | null> => (opts.links && want ? (await issueShareToken(dataId, kind, id, 7)).path : null);
  return {
    deposits: await Promise.all(deposits.filter((d) => d.status !== "cancelled" && d.status !== "expired").map(async (d) => ({ id: d.id, label: d.label, amount_minor: d.amount_minor, applied_minor: d.applied_minor, refunded_minor: d.refunded_minor, currency: d.currency, status: d.status, refundable: d.refundable, cutoff_hours: d.cutoff_hours, created_at: d.created_at, path: await link("deposit", d.id, d.status === "pending") }))),
    plans: await Promise.all(plans.map(async (p) => ({ id: p.id, invoice_number: p.invoice_number, status: p.status, total_minor: p.total_minor, paid_minor: p.paid_minor, remaining_minor: p.remaining_minor, currency: p.currency, autopay: p.autopay, instalments: p.instalments, path: await link("payment_plan", p.id, p.status !== "cancelled" && p.status !== "completed") }))),
    cards: await Promise.all(cards.map(async (m) => ({ id: m.id, label: m.label, status: m.status, purpose: m.purpose, currency: m.currency, max_charge_minor: m.max_charge_minor, charged_minor: m.charged_minor, consent_text: m.consent_text, path: await link("card_request", m.id, m.status === "requested") }))),
    simulated,
    online,
  };
}

export const PortalPaymentActionSchema = z
  .object({ action: z.enum(["remove_card", "pay_off", "pay_next"]), id: z.string().min(1).max(100) })
  .strict();
export type PortalPaymentAction = z.infer<typeof PortalPaymentActionSchema>;

/** A row of another customer is indistinguishable from a missing one. */
export async function runPortalPaymentAction(dataId: string, contactId: string, input: PortalPaymentAction): Promise<{ pay_url: string | null }> {
  if (input.action === "remove_card") {
    await removeMethod(dataId, input.id, "customer", contactId);
    return { pay_url: null };
  }
  const plan = await getPlan(dataId, input.id);
  if (!plan || plan.contact_id !== contactId) throw new PayFlexError("not_found", "Payment plan not found", 404);
  if (input.action === "pay_off") {
    await payOffPlan(dataId, plan.id);
    return { pay_url: null };
  }
  return { pay_url: await nextPayUrl(dataId, plan.id) };
}
