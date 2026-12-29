import { randomBytes, randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { createPayLink, getInvoice, recordPayment, voidInvoice } from "@/lib/money/invoices";
import { PaymentProviderError, PaymentsNotSetUpError } from "@/lib/payments/errors";
import { canSaveFor, capabilities, providerFor } from "@/lib/payments/resolve";
import { startSetup, type SavedMethod } from "@/lib/payments/setups";
import { hashToken } from "@/lib/share-tokens";
import { recordConsent, type ConsentEvidence } from "@/lib/privacy/consent";
import { logger } from "@/lib/log/logger";
import { billNow, claimCharge, issueChargeInvoice, onInvoicePaid } from "./billing";
import { notifyMember, payUrlFor } from "./notify";
import { emailDate, emailMoney } from "@/lib/money/email-locale";
import { emailText } from "@/lib/i18n/email";
import { WorkLockedError, withWorkLock } from "@/lib/system/work-lock";
import { MembershipError, getPlanBySlug, getPlanRowById, seatsUsed, type PlanDTO, type PlanRow } from "./plans";
import { ACCESS_STATUSES, RETRY_DAYS, advancePeriod, isPlanInterval, membershipMetrics, periodContaining, prorate, type MembershipMetrics, type MetricRow, type PlanInterval, type SubStatus } from "./pure";
import { SUB_COLS, getSubRow, getSubscription, type SubRow, type SubscriptionDTO } from "./store";

const DAY_MS = 86_400_000;
const iso = (d: Date): string => d.toISOString();
const toDate = (v: string | Date): Date => new Date(v);

export const SubscribeSchema = z
  .object({
    contact: z
      .object({
        name: z.string().trim().min(1).max(200),
        email: z.string().trim().toLowerCase().email().max(320),
        phone: z.string().trim().max(40).optional(),
      })
      .strict(),
    quantity: z.number().int().min(1).max(100).default(1),
    consent: z.object({ terms: z.literal(true), marketing: z.boolean().optional() }).strict(),
  })
  .strict();
export type SubscribeInput = z.infer<typeof SubscribeSchema>;

export interface SubscribeResult {
  subscription_id: string;
  status: SubStatus;
  /** Where to send the customer to pay (first invoice), or null for a free trial / free plan. */
  pay_url: string | null;
  trial_ends_at: string | null;
  join_token: string;
}

const CONTACT_BY_EMAIL = `SELECT id FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`;

/**
 * Find a contact by email or create one tagged "membership". An existing contact is reused for the
 * subscription but its consent ledger is never touched: an unverified email address proves nothing.
 */
async function matchOrCreateContact(dataId: string, c: { name: string; email: string; phone?: string | null }): Promise<{ id: string; created: boolean }> {
  const existing = await queryOne<{ id: string }>(CONTACT_BY_EMAIL, [dataId, c.email]);
  if (existing) return { id: existing.id, created: false };
  const id = randomUUID();
  await query(
    `INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, tags, lifecycle, notes, last_contact)
     VALUES ($1, $2, 'general', $3, $4, $5, '["membership"]', 'customer', NULL, NOW())`,
    [id, dataId, c.name.trim().slice(0, 200), c.email, c.phone?.trim() || null]
  );
  void emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: "membership" } });
  return { id, created: true };
}

/** How long a sign-up waits for another one on the same limited plan. */
const SEAT_WAIT_MS = 10_000;

/**
 * Do `work`, which takes a place on a plan, while no one else can take one: counted and saved under one lock per plan,
 * so two people joining at once cannot both get the last place. A plan without a limit needs no lock.
 */
async function withPlanSeat<T>(plan: Pick<PlanDTO, "id" | "max_members">, dataId: string, contactId: string | null, work: () => Promise<T>): Promise<T> {
  const max = plan.max_members;
  if (max === null) return work();
  // Told apart from a lock that `work` itself could not get.
  let inside = false;
  try {
    return await withWorkLock(
      `membership-seats:${dataId}:${plan.id}`,
      async () => {
        inside = true;
        if ((await seatsUsed(plan.id, contactId)) >= max) throw new MembershipError("plan_full", "This plan is full", 409);
        return work();
      },
      SEAT_WAIT_MS
    );
  } catch (err) {
    if (!inside && err instanceof WorkLockedError) throw new MembershipError("busy", "Several people are joining this plan right now. Please try again in a moment.", 409);
    throw err;
  }
}

/**
 * Public sign-up: contact + subscription + first invoice (setup fee + first period) + pay link.
 *
 * The caller is anonymous and only typed an address, which may be someone else's and may already have a sign-up
 * here. So the result is for this server only: the next step (the pay link, or that the membership has started)
 * goes by email to the address on file, and the public route answers the same for every address.
 */
export async function subscribe(dataId: string, planSlug: string, input: SubscribeInput, evidence: ConsentEvidence = {}, now: Date = new Date()): Promise<SubscribeResult> {
  const plan = await getPlanBySlug(dataId, planSlug);
  if (!plan || !plan.active) throw new MembershipError("plan_unavailable", "This plan is not available", 404);
  if (input.quantity > 1 && !plan.allow_quantity) throw new MembershipError("quantity_not_allowed", "This plan is sold one at a time");
  if (plan.max_members !== null && (await seatsUsed(plan.id)) >= plan.max_members) throw new MembershipError("plan_full", "This plan is full", 409);

  const pay = await capabilities(dataId, plan.currency);
  // Nothing is created for a plan that could never be paid.
  if (!pay.checkout.supported && (plan.amount_minor > 0 || plan.setup_fee_minor > 0)) throw new MembershipError("payments_unavailable", "Online payment is not available yet", 503);

  // Already a member (under any contact with this address): nothing is created or changed, and only that inbox is told.
  const member = await queryOne<{ id: string; status: SubStatus; contact_id: string }>(
    `SELECT s.id, s.status, s.contact_id FROM customer_subscriptions s JOIN crm_contacts c ON c.id = s.contact_id AND c.user_id = s.user_id
     WHERE s.user_id = $1 AND s.plan_id = $2 AND lower(c.email) = $3 AND s.status IN ('trialing', 'active', 'past_due', 'paused') ORDER BY s.created_at ASC LIMIT 1`,
    [dataId, plan.id, input.contact.email.trim().toLowerCase()]
  );
  if (member) {
    await notifyMember(dataId, member.contact_id, { kind: "membership_already", subscriptionId: member.id, template: "membershipAlready", vars: () => ({ plan: plan.name }) });
    return { subscription_id: member.id, status: member.status, pay_url: null, trial_ends_at: null, join_token: "" };
  }

  const contact = await matchOrCreateContact(dataId, input.contact);
  if (contact.created && input.consent.marketing !== undefined) {
    void recordConsent(dataId, { kind: "contact", id: contact.id }, "marketing_email", input.consent.marketing ? "granted" : "withdrawn", "form", { ...evidence, text: "Membership sign-up" }).catch(() => undefined);
  }
  const res = await withPlanSeat(plan, dataId, contact.id, () => startSubscription(dataId, plan, contact.id, input.quantity, pay.provider, { kind: "public" }, now));
  await emailNextStep(dataId, plan.name, res);
  return res;
}

/** What the person who signed up (or signed up again) does next. A trial's "it has started" email is sent where the trial is made. */
async function emailNextStep(dataId: string, planName: string, res: AddMemberResult): Promise<void> {
  const { pay_url: url, invoice_id: invoiceId, subscription_id: subscriptionId } = res;
  if (url && invoiceId) {
    const invoice = await getInvoice(dataId, invoiceId);
    if (!invoice) return;
    await notifyMember(dataId, res.contact_id, {
      kind: "membership_invoice",
      subscriptionId,
      template: "membershipInvoice",
      vars: (t) => ({ plan: planName, amount: emailMoney(t, invoice.outstanding_minor, invoice.currency), payLine: emailText("email.membershipInvoice.payLine", t.locale, { url }) }),
      extra: { pay_url: url },
    });
  } else if (res.status === "active") {
    await notifyMember(dataId, res.contact_id, { kind: "membership_joined", subscriptionId, template: "membershipJoined", vars: () => ({ plan: planName }) });
  }
}

/** How a member is paying when staff add them: access now and an invoice, access once paid by link, or cash already taken. */
export const ADD_PAYMENT_MODES = ["invoice", "cash", "pay_link"] as const;
export type AddPaymentMode = (typeof ADD_PAYMENT_MODES)[number];

export const AddMemberSchema = z
  .object({
    plan_id: z.string().min(1).max(100),
    /** An existing contact of the workspace. */
    contact_id: z.string().min(1).max(100).optional(),
    /** Or a customer typed in: matched by email, created when new. */
    contact: z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().toLowerCase().email().max(320), phone: z.string().trim().max(40).optional() }).strict().optional(),
    quantity: z.number().int().min(1).max(100).default(1),
    /** The day the membership starts, YYYY-MM-DD. Up to a year back (moving a member across) or ahead. */
    start_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    payment: z.enum(ADD_PAYMENT_MODES),
    /** Cash and transfers: a receipt number or note kept with the payment. */
    reference: z.string().trim().max(120).nullable().optional(),
  })
  .strict()
  .refine((v) => Boolean(v.contact_id) !== Boolean(v.contact), { message: "Choose a customer, or type a new one" });
export type AddMemberInput = z.infer<typeof AddMemberSchema>;

export interface AddMemberResult extends SubscribeResult {
  invoice_id: string | null;
  contact_id: string;
}

/** The start of a day as a date; null when the text is not a real date or is more than a year from today. */
export function parseStartDate(ymd: string, now: Date): Date | null {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== ymd) return null;
  return Math.abs(d.getTime() - now.getTime()) > 366 * DAY_MS ? null : d;
}

/**
 * Staff add a member without the public page: through the same sign-up path (`startSubscription`), billed with the
 * first invoice, but the way of paying is staff's choice. No free trial: they are being paid for.
 */
export async function addMember(dataId: string, input: AddMemberInput, now: Date = new Date()): Promise<AddMemberResult> {
  const planRow = await getPlanRowById(input.plan_id);
  if (!planRow || planRow.user_id !== dataId) throw new MembershipError("plan_unavailable", "That plan was not found", 404);
  const plan = await getPlanBySlug(dataId, planRow.slug);
  if (!plan || !plan.active) throw new MembershipError("plan_unavailable", "That plan is archived. Restore it before adding members.", 409);
  if (input.quantity > 1 && !plan.allow_quantity) throw new MembershipError("quantity_not_allowed", "This plan is sold one at a time");
  // Someone whose own unpaid sign-up holds the last place can still be added: it is replaced, not doubled.
  const known = input.contact_id ?? (input.contact ? (await queryOne<{ id: string }>(CONTACT_BY_EMAIL, [dataId, input.contact.email]))?.id : null) ?? null;
  if (plan.max_members !== null && (await seatsUsed(plan.id, known)) >= plan.max_members) throw new MembershipError("plan_full", "This plan is full", 409);
  const startAt = input.start_date ? parseStartDate(input.start_date, now) : now;
  if (!startAt) throw new MembershipError("invalid_date", "Pick a start date within a year of today");

  const pay = await capabilities(dataId, plan.currency);
  if (input.payment === "pay_link" && !pay.checkout.supported && (plan.amount_minor > 0 || plan.setup_fee_minor > 0)) {
    throw new MembershipError("payments_unavailable", "Online payment is not set up, so a pay link cannot be sent. Invoice them or mark the payment as paid.", 409);
  }
  let contactId: string;
  if (input.contact_id) {
    const c = await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND id = $2 AND deleted_at IS NULL`, [dataId, input.contact_id]);
    if (!c) throw new MembershipError("contact_not_found", "That customer was not found", 404);
    contactId = c.id;
  } else {
    contactId = (await matchOrCreateContact(dataId, input.contact as NonNullable<AddMemberInput["contact"]>)).id;
  }
  // Held until the payment is recorded: a second person adding the same customer now must not see a half-made
  // sign-up, which looks like an old unpaid one and would be replaced and billed again.
  // The plan's lock is always taken before the customer's, so two callers can never wait for each other.
  const res = await withPlanSeat(plan, dataId, contactId, () =>
    withWorkLock(`membership:${dataId}:${plan.id}:${contactId}`, () =>
      startSubscription(dataId, plan, contactId, input.quantity, pay.provider, { kind: "staff", payment: input.payment, reference: input.reference ?? null, startAt }, now)
    )
  ).catch((err) => {
    throw err instanceof WorkLockedError ? new MembershipError("already_member", "Someone is adding this customer to this plan right now. Refresh the page in a moment.", 409) : err;
  });
  return { ...res, contact_id: contactId };
}

type HowStarted = { kind: "public" } | { kind: "staff"; payment: AddPaymentMode; reference: string | null; startAt: Date };

/** Everything after the customer is known: the subscription row, its first charge and invoice, and how it gets paid. */
async function startSubscription(dataId: string, plan: PlanDTO, contactId: string, quantity: number, provider: string | null, how: HowStarted, now: Date): Promise<AddMemberResult> {
  const staff = how.kind === "staff" ? how : null;
  const begin = staff ? staff.startAt : now;
  const planRow = await getPlanRowById(plan.id);
  if (!planRow) throw new MembershipError("plan_unavailable", "This plan is not available", 404);
  const token = randomBytes(18).toString("base64url");

  // A repeat submit while the first sign-up is still unpaid resumes it instead of piling up duplicates.
  const open = await queryOne<SubRow>(
    `SELECT ${SUB_COLS} FROM customer_subscriptions WHERE user_id = $1 AND plan_id = $2 AND contact_id = $3 AND status = 'incomplete' ORDER BY created_at DESC LIMIT 1`,
    [dataId, plan.id, contactId]
  );
  if (staff) {
    const live = await queryOne<{ id: string }>(`SELECT id FROM customer_subscriptions WHERE user_id = $1 AND plan_id = $2 AND contact_id = $3 AND status IN ('trialing', 'active', 'past_due', 'paused') LIMIT 1`, [dataId, plan.id, contactId]);
    if (live) throw new MembershipError("already_member", "This customer is already a member of this plan", 409);
    // An unpaid sign-up from the public page is replaced, so the customer is not billed twice.
    if (open) await cancelSubscription(dataId, open.id, { atPeriodEnd: false, by: "staff", reason: "replaced_by_staff" });
  } else if (open) {
    const charge = await queryOne<{ invoice_id: string | null }>(`SELECT invoice_id FROM subscription_charges WHERE subscription_id = $1 ORDER BY period_start ASC LIMIT 1`, [open.id]);
    const payUrl = charge?.invoice_id ? (await createPayLink(dataId, charge.invoice_id).catch(() => null))?.url ?? null : null;
    if (payUrl) {
      await query(`UPDATE customer_subscriptions SET join_token_hash = $2, updated_at = NOW() WHERE id = $1`, [open.id, hashToken(token)]);
      return { subscription_id: open.id, status: "incomplete", pay_url: payUrl, trial_ends_at: null, join_token: token, invoice_id: charge?.invoice_id ?? null, contact_id: contactId };
    }
  }

  const id = randomUUID();
  // One trial per (contact, plan): a repeat sign-up with the same email starts billing immediately instead of restarting the trial.
  const priorTrial = plan.trial_days > 0 && !staff ? await queryOne(`SELECT id FROM customer_subscriptions WHERE user_id = $1 AND plan_id = $2 AND contact_id = $3 AND trial_ends_at IS NOT NULL LIMIT 1`, [dataId, plan.id, contactId]) : null;
  const trial = plan.trial_days > 0 && !priorTrial && !staff;
  const trialEnd = trial ? new Date(begin.getTime() + plan.trial_days * DAY_MS) : null;
  // A back-dated start (staff moving a member across) bills the period that contains today. Starting the first period
  // on the old date would leave its end in the past, and the renewal run would then invoice every period since, one after another.
  const interval = isPlanInterval(plan.interval) ? plan.interval : "month";
  const first = trialEnd ? { start: begin, end: trialEnd } : periodContaining(begin, now, interval, Number(plan.interval_count));
  const periodStart = first.start;
  const periodEnd = first.end;
  await query(
    `INSERT INTO customer_subscriptions (id, user_id, plan_id, contact_id, status, quantity, start_at, trial_ends_at, current_period_start, current_period_end, next_charge_at,
       cancel_at_period_end, payment_ref, provider, failed_attempts, pending_adjustment_minor, join_token_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$13,$9,$10,FALSE,NULL,$11,0,0,$12)`,
    [id, dataId, plan.id, contactId, trial ? "trialing" : "incomplete", quantity, iso(begin), trialEnd ? iso(trialEnd) : null, iso(periodEnd), trialEnd ? iso(trialEnd) : null, provider, hashToken(token), iso(periodStart)]
  );
  const sub = await getSubRow(dataId, id);
  if (!sub) throw new Error("Subscription vanished after insert");

  let payUrl: string | null = null;
  let invoiceId: string | null = null;
  let status: SubStatus = trial ? "trialing" : "incomplete";
  const setupFee = plan.setup_fee_minor;
  // Trial: only a setup fee is billed now. No trial: setup fee + first period.
  if (!trial || setupFee > 0) {
    const { charge } = await claimCharge(dataId, sub, periodStart, periodEnd, plan.currency);
    const due = staff && begin.getTime() > now.getTime() ? begin : now;
    const made = await issueChargeInvoice(dataId, sub, planRow, charge, { includePeriod: !trial, setupFeeMinor: setupFee, adjustmentMinor: 0, periodStart, periodEnd, now: due });
    if (made && made.invoice.total_minor > 0) {
      invoiceId = made.invoice.id;
      await query(`UPDATE customer_subscriptions SET last_invoice_id = $2 WHERE id = $1`, [id, made.invoice.id]);
      if (!staff) {
        payUrl = (await createPayLink(dataId, made.invoice.id)).url;
      } else if (staff.payment === "cash") {
        // Money already in hand: the invoice's paid step activates the membership.
        await recordPayment({ invoiceId: made.invoice.id, provider: "cash", providerRef: staff.reference ? `${staff.reference}`.slice(0, 120) : `member:${id}`, amountMinor: made.invoice.total_minor, currency: made.invoice.currency, status: "succeeded" });
        status = ((await getSubRow(dataId, id))?.status as SubStatus | undefined) ?? "active";
      } else {
        payUrl = await payUrlFor(dataId, made.invoice.id);
        if (staff.payment === "pay_link" && !payUrl) throw new MembershipError("payments_unavailable", "The pay link could not be made. Invoice them or mark the payment as paid.", 409);
        const total = made.invoice.total_minor;
        const currency = made.invoice.currency;
        await notifyMember(dataId, contactId, {
          kind: "membership_invoice",
          subscriptionId: id,
          template: "membershipInvoice",
          vars: (t) => ({ plan: plan.name, amount: emailMoney(t, total, currency), payLine: payUrl ? emailText("email.membershipInvoice.payLine", t.locale, { url: payUrl }) : "" }),
          extra: { pay_url: payUrl },
        });
        if (staff.payment === "invoice") {
          // Access now, paid later: the same follow-up a renewal that waits for the customer gets.
          const next = new Date(Math.max(begin.getTime(), now.getTime()) + RETRY_DAYS[0] * DAY_MS);
          await query(`UPDATE customer_subscriptions SET status = 'active', failed_attempts = 1, next_charge_at = $2, updated_at = NOW() WHERE id = $1 AND status = 'incomplete'`, [id, iso(next)]);
          status = "active";
        }
      }
    } else if (made) {
      // Free plan: nothing to pay, the membership starts now.
      invoiceId = made.invoice.id;
      await query(`UPDATE subscription_charges SET status = 'paid' WHERE id = $1`, [charge.id]);
      await query(`UPDATE customer_subscriptions SET status = 'active', next_charge_at = $2, last_invoice_id = $3 WHERE id = $1 AND status = 'incomplete'`, [id, iso(periodEnd), made.invoice.id]);
      status = "active";
    }
  }
  if (!trial && !invoiceId) status = "active";
  await emitEvent(dataId, {
    type: "membership.subscribed",
    entity: "subscription",
    entityId: id,
    data: { contact_id: contactId, plan_id: plan.id, plan_slug: plan.slug, plan: plan.name, quantity, trial_ends_at: trialEnd ? iso(trialEnd) : null, amount_minor: plan.amount_minor * quantity, currency: plan.currency, ...(staff ? { added_by: "staff", payment: staff.payment } : {}) },
  });
  if (trial) {
    await notifyMember(dataId, contactId, {
      kind: "membership_trial_started",
      subscriptionId: id,
      template: "membershipTrialStarted",
      vars: (t) => ({ plan: plan.name, date: trialEnd ? emailDate(t, trialEnd) : "" }),
    });
  }
  return { subscription_id: id, status, pay_url: payUrl, trial_ends_at: trialEnd ? iso(trialEnd) : null, join_token: token, invoice_id: invoiceId, contact_id: contactId };
}

/* ── lifecycle actions ────────────────────────────────────────────────────── */

async function mustGet(dataId: string, id: string): Promise<SubRow> {
  const sub = await getSubRow(dataId, id);
  if (!sub) throw new MembershipError("not_found", "Subscription not found", 404);
  return sub;
}

export interface CancelOpts {
  /** Keep access until the paid period ends (default). `false` ends the membership now. */
  atPeriodEnd?: boolean;
  by?: "staff" | "customer" | "system";
  reason?: string | null;
}

export async function cancelSubscription(dataId: string, id: string, opts: CancelOpts = {}): Promise<SubscriptionDTO> {
  const sub = await mustGet(dataId, id);
  if (sub.status === "cancelled" || sub.status === "expired") throw new MembershipError("already_ended", "This membership has already ended", 409);
  const by = opts.by ?? "staff";
  const immediate = opts.atPeriodEnd === false || sub.status === "incomplete" || sub.status === "paused";
  if (immediate) {
    await query(`UPDATE customer_subscriptions SET status = 'cancelled', cancelled_at = NOW(), cancel_at_period_end = FALSE, next_charge_at = NULL, pause_until = NULL, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId]);
    // An unpaid invoice for a membership that no longer exists must stop chasing the customer.
    const open = await queryOne<{ id: string; invoice_id: string | null }>(`SELECT id, invoice_id FROM subscription_charges WHERE subscription_id = $1 AND status = 'pending' ORDER BY period_start DESC LIMIT 1`, [id]);
    if (open) {
      await query(`UPDATE subscription_charges SET status = 'void' WHERE id = $1 AND status = 'pending'`, [open.id]);
      if (open.invoice_id) await voidInvoice(dataId, open.invoice_id).catch(() => undefined);
    }
    await emitEvent(dataId, { type: "membership.cancelled", entity: "subscription", entityId: id, data: { contact_id: sub.contact_id, reason: opts.reason ?? "cancelled", by, immediate: true } });
  } else {
    await query(`UPDATE customer_subscriptions SET cancel_at_period_end = TRUE, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId]);
    await emitEvent(dataId, { type: "membership.cancelled", entity: "subscription", entityId: id, data: { contact_id: sub.contact_id, reason: opts.reason ?? "cancel_at_period_end", by, immediate: false, ends_at: sub.current_period_end ? toDate(sub.current_period_end).toISOString() : null } });
  }
  return (await getSubscription(dataId, id)) as SubscriptionDTO;
}

/** Undo "cancel at period end" before the period closes. */
export async function keepSubscription(dataId: string, id: string): Promise<SubscriptionDTO> {
  const sub = await mustGet(dataId, id);
  if (sub.status === "cancelled" || sub.status === "expired") throw new MembershipError("already_ended", "This membership has already ended", 409);
  await query(`UPDATE customer_subscriptions SET cancel_at_period_end = FALSE, updated_at = NOW() WHERE id = $1 AND user_id = $2`, [id, dataId]);
  return (await getSubscription(dataId, id)) as SubscriptionDTO;
}

export async function pauseSubscription(dataId: string, id: string, opts: { until?: Date | null; enforcePlan?: boolean } = {}, now: Date = new Date()): Promise<SubscriptionDTO> {
  const sub = await mustGet(dataId, id);
  if (sub.status !== "active" || Number(sub.failed_attempts) > 0) throw new MembershipError("cannot_pause", "Only an active, up-to-date membership can be paused", 409);
  if (opts.enforcePlan) {
    const plan = await getPlanRowById(sub.plan_id);
    if (!plan?.allow_pause) throw new MembershipError("pause_not_allowed", "This plan cannot be paused", 403);
  }
  if (opts.until && opts.until.getTime() <= now.getTime()) throw new MembershipError("invalid_date", "Pause end must be in the future");
  await query(
    `UPDATE customer_subscriptions SET status = 'paused', pause_until = $3, next_charge_at = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'active'`,
    [id, dataId, opts.until ? iso(opts.until) : null]
  );
  await emitEvent(dataId, { type: "membership.paused", entity: "subscription", entityId: id, data: { contact_id: sub.contact_id, until: opts.until ? iso(opts.until) : null } });
  return (await getSubscription(dataId, id)) as SubscriptionDTO;
}

/** Resume starts a fresh billing period now; time left on the interrupted period is forfeited. */
export async function resumeSubscription(dataId: string, id: string, now: Date = new Date()): Promise<SubscriptionDTO> {
  const sub = await mustGet(dataId, id);
  if (sub.status !== "paused") throw new MembershipError("not_paused", "This membership is not paused", 409);
  await query(
    `UPDATE customer_subscriptions SET status = 'active', pause_until = NULL, current_period_end = $3, next_charge_at = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'paused'`,
    [id, dataId, iso(now)]
  );
  return (await getSubscription(dataId, id)) as SubscriptionDTO;
}

export interface ChangeInput {
  planSlug?: string;
  quantity?: number;
}

/**
 * Switch plan and/or quantity. The unused part of the paid period is credited against the new price on the next
 * invoice. A change between, say, monthly and yearly cannot share a period: the unused time is credited and a new
 * period at the new price starts, and is billed, now.
 */
export async function changeSubscription(dataId: string, id: string, input: ChangeInput, now: Date = new Date()): Promise<{ subscription: SubscriptionDTO; proration_minor: number; new_period: boolean }> {
  const sub = await mustGet(dataId, id);
  if (!["active", "trialing", "past_due"].includes(sub.status)) throw new MembershipError("cannot_change", "This membership cannot be changed in its current state", 409);
  const oldPlan = await getPlanRowById(sub.plan_id);
  if (!oldPlan) throw new MembershipError("not_found", "Plan not found", 404);
  let newPlan: PlanRow | PlanDTO = oldPlan;
  if (input.planSlug) {
    const p = await getPlanBySlug(dataId, input.planSlug);
    if (!p || !p.active) throw new MembershipError("plan_unavailable", "That plan is not available", 404);
    if (p.currency !== oldPlan.currency) throw new MembershipError("currency_mismatch", "Plans in a different currency cannot be switched in place");
    if (p.id !== sub.plan_id && p.max_members !== null && (await seatsUsed(p.id)) >= p.max_members) throw new MembershipError("plan_full", "That plan is full", 409);
    newPlan = p;
  }
  const newQty = input.quantity ?? Number(sub.quantity);
  if (!Number.isInteger(newQty) || newQty < 1 || newQty > 100) throw new MembershipError("invalid_quantity", "Quantity must be between 1 and 100");

  let net = 0;
  // Only a paid, running period earns a proration; during a trial or with an unpaid invoice the new price just applies from the next charge.
  const lastPaid = sub.current_period_start && sub.current_period_end && sub.status === "active" && Number(sub.failed_attempts) === 0;
  const newPeriod = Boolean(lastPaid) && (newPlan.interval !== oldPlan.interval || Number(newPlan.interval_count) !== Number(oldPlan.interval_count));
  if (newPeriod && sub.cancel_at_period_end) throw new MembershipError("cannot_change", "This membership is set to end, so how often it is billed cannot be changed", 409);
  if (lastPaid && sub.current_period_start && sub.current_period_end) {
    const share = prorate({
      oldUnitMinor: Number(oldPlan.amount_minor),
      oldQty: Number(sub.quantity),
      newUnitMinor: Number(newPlan.amount_minor),
      newQty,
      periodStart: toDate(sub.current_period_start),
      periodEnd: toDate(sub.current_period_end),
      now,
    });
    // The new price is for a whole new period then, not for what was left of the old one.
    net = newPeriod ? -share.creditMinor : share.netMinor;
  }
  // Only from the plan the figures above were worked out on: a change sent twice must not credit the unused time twice.
  const save = () =>
    query(
      `UPDATE customer_subscriptions SET plan_id = $3, quantity = $4, pending_adjustment_minor = pending_adjustment_minor + $5, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND plan_id = $6 AND quantity = $7 RETURNING id`,
      [id, dataId, newPlan.id, newQty, net, sub.plan_id, Number(sub.quantity)]
    );
  const changed = newPlan.id === sub.plan_id ? await save() : await withPlanSeat({ id: newPlan.id, max_members: newPlan.max_members === null ? null : Number(newPlan.max_members) }, dataId, null, save);
  if (changed.length === 0) throw new MembershipError("cannot_change", "This membership was just changed. Refresh and try again.", 409);
  if (newPeriod) {
    await query(
      `UPDATE customer_subscriptions SET current_period_end = $3, next_charge_at = $4, billing_anchor_at = $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'active'`,
      [id, dataId, iso(now), iso(new Date(now.getTime() - 1000))]
    );
    // If this does not go through, the scheduled run bills it.
    await billNow(dataId, id, now);
  }
  return { subscription: (await getSubscription(dataId, id)) as SubscriptionDTO, proration_minor: net, new_period: newPeriod };
}

/**
 * Simulated provider only: put a test card on file. Real providers keep a card through their own page, see
 * `startMethodSetup`, which ends in `applySavedMethod`.
 */
export async function setPaymentMethod(dataId: string, id: string, opts: { simulate?: "ok" | "decline" } = {}, now: Date = new Date()): Promise<SubscriptionDTO> {
  const sub = await mustGet(dataId, id);
  if (sub.status === "cancelled" || sub.status === "expired") throw new MembershipError("already_ended", "This membership has already ended", 409);
  try {
    const { provider, accountId } = await providerFor(dataId);
    if (accountId) throw new MembershipError("setup_required", "The card has to be saved on the payment provider's page", 409);
    const c = await queryOne<{ full_name: string | null; email: string | null }>(`SELECT full_name, email FROM crm_contacts WHERE id = $1 AND user_id = $2`, [sub.contact_id, dataId]);
    const { customerRef } = await provider.createCustomer({ contactId: sub.contact_id, email: c?.email ?? null, name: c?.full_name ?? "Customer" });
    const { paymentRef } = await provider.attachPaymentMethod({ customerRef, simulate: opts.simulate });
    return await applySavedMethod(dataId, id, { providerId: provider.id, accountId: null, customerRef, paymentRef, label: null }, now);
  } catch (err) {
    if (err instanceof MembershipError) throw err;
    if (err instanceof PaymentsNotSetUpError) throw new MembershipError("not_available", "Saving a payment method is not available here", 403);
    logger.warn("payment method update failed", { err: err instanceof Error ? err.message : String(err) });
    throw new MembershipError("provider_unavailable", "Saving a payment method is not available right now", 501);
  }
}

/** Open the provider's page for a card. */
export async function startMethodSetup(dataId: string, id: string, returnUrl: string): Promise<{ url: string }> {
  const sub = await mustGet(dataId, id);
  if (sub.status === "cancelled" || sub.status === "expired") throw new MembershipError("already_ended", "This membership has already ended", 409);
  const plan = await getPlanRowById(sub.plan_id);
  if (!plan) throw new MembershipError("plan_unavailable", "This plan is not available", 404);
  const ok = await canSaveFor(dataId, plan.currency, sub.contact_id);
  if (!ok.supported) throw new MembershipError(ok.reason ?? "not_available", "A card cannot be saved here", 409);
  try {
    return await startSetup(dataId, { purpose: "membership", targetId: id, contactId: sub.contact_id, currency: plan.currency, returnUrl });
  } catch (err) {
    if (err instanceof PaymentsNotSetUpError) throw new MembershipError("not_available", "Saving a payment method is not available here", 403);
    if (err instanceof PaymentProviderError) throw new MembershipError("provider_unavailable", "Saving a payment method is not available right now", 501);
    throw err;
  }
}

/** Keep a saved method with the account it belongs to. A past-due membership retries straight away with it. */
export async function applySavedMethod(dataId: string, id: string, m: SavedMethod, now: Date = new Date()): Promise<SubscriptionDTO> {
  const done = await query<{ id: string }>(
    `UPDATE customer_subscriptions SET payment_ref = $3, provider = $4, payment_account_id = $6,
            next_charge_at = CASE WHEN status = 'past_due' THEN $5::timestamptz ELSE next_charge_at END, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status NOT IN ('cancelled', 'expired') RETURNING id`,
    [id, dataId, m.paymentRef, m.providerId, iso(now), m.accountId]
  );
  if (done.length === 0) throw new MembershipError("already_ended", "This membership has already ended", 409);
  return (await getSubscription(dataId, id)) as SubscriptionDTO;
}

/* ── access + analytics ───────────────────────────────────────────────────── */

/**
 * Does this contact hold a membership that grants access right now? Trialing, active and past-due
 * (grace period before the final retry) count; paused, cancelled and expired do not. Pass a plan slug to
 * check one plan. Never throws: false when the module's tables are missing.
 */
export async function hasActiveMembership(dataId: string, contactId: string, planSlug?: string): Promise<boolean> {
  try {
    const params: unknown[] = [dataId, contactId, [...ACCESS_STATUSES]];
    let sql = `SELECT 1 AS ok FROM customer_subscriptions s JOIN membership_plans p ON p.id = s.plan_id WHERE s.user_id = $1 AND s.contact_id = $2 AND s.status = ANY($3::text[])`;
    if (planSlug) {
      params.push(planSlug);
      sql += ` AND p.slug = $4`;
    }
    return Boolean(await queryOne(`${sql} LIMIT 1`, params));
  } catch {
    return false;
  }
}

export async function loadMetrics(dataId: string, now: Date = new Date()): Promise<MembershipMetrics> {
  const rows = await query<{
    status: string; amount_minor: string | number; quantity: number; interval: string; interval_count: number; currency: string;
    start_at: string | Date; cancelled_at: string | Date | null; trial_ends_at: string | Date | null; converted: boolean;
  }>(
    `SELECT s.status, p.amount_minor, s.quantity, p.interval, p.interval_count, p.currency, s.start_at, s.cancelled_at, s.trial_ends_at,
            EXISTS (SELECT 1 FROM subscription_charges c WHERE c.subscription_id = s.id AND c.status = 'paid' AND (s.trial_ends_at IS NULL OR c.period_start >= s.trial_ends_at)) AS converted
       FROM customer_subscriptions s JOIN membership_plans p ON p.id = s.plan_id WHERE s.user_id = $1 LIMIT 20000`,
    [dataId]
  );
  const metricRows: MetricRow[] = rows.map((r) => ({
    status: r.status as SubStatus,
    amount_minor: Number(r.amount_minor),
    quantity: Number(r.quantity),
    interval: r.interval as PlanInterval,
    interval_count: Number(r.interval_count),
    currency: r.currency,
    start_at: r.start_at,
    cancelled_at: r.cancelled_at,
    trial_ends_at: r.trial_ends_at,
    converted: Boolean(r.converted),
  }));
  return membershipMetrics(metricRows, now);
}

export { onInvoicePaid };
