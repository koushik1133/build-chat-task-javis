import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { getI18n, type I18nBundle } from "@/lib/i18n/public";
import { toLocale } from "@/lib/i18n/core";
import { logger } from "@/lib/log/logger";
import { createInvoice, getInvoice, recordPayment, recomputeInvoiceStatus, voidInvoice } from "@/lib/money/invoices";
import { emailMoney } from "@/lib/money/email-locale";
import { fmtMoney } from "@/lib/money/format";
import { businessName } from "@/lib/money/quotes";
import { chargeSavedOnce } from "@/lib/payments/charges";
import { PaymentProviderError, PaymentsNotSetUpError } from "@/lib/payments/errors";
import { simulatedPaymentsAllowed } from "@/lib/payments";
import { canSaveFor, capabilities, providerFor, providerForAccount } from "@/lib/payments/resolve";
import { startSetup, type SavedMethod } from "@/lib/payments/setups";
import { issueShareToken } from "@/lib/share-tokens";
import { tableExists } from "@/lib/table-exists";
import { PayFlexError, isUniqueViolation } from "./errors";
import { sendCardCharged, sendCardRequest } from "./notify";

/**
 * Cards on file. A saved method only exists with the consent text the customer saw, and `charged_minor` can never
 * pass `max_charge_minor`: every charge first adds its amount with a conditional UPDATE (the claim), then calls the
 * provider, and gives the amount back when the provider says no. A charge whose outcome is unknown keeps its claim
 * and is retried with the same idempotency key, so the customer is charged once or not at all.
 */

export type MethodPurpose = "card_on_file" | "payment_plan";
export type MethodStatus = "requested" | "active" | "removed";

export interface SavedMethodDTO {
  id: string;
  contact_id: string;
  contact_name: string | null;
  purpose: MethodPurpose;
  booking_id: string | null;
  status: MethodStatus;
  provider: string | null;
  label: string | null;
  purpose_text: string | null;
  currency: string;
  max_charge_minor: number;
  charged_minor: number;
  available_minor: number;
  consent_text: string | null;
  consent_at: string | null;
  removed_at: string | null;
  created_at: string;
}
interface MethodRow extends Omit<SavedMethodDTO, "max_charge_minor" | "charged_minor" | "available_minor" | "consent_at" | "removed_at" | "created_at"> {
  user_id: string;
  payment_ref: string | null;
  payment_account_id: string | null;
  max_charge_minor: string | number;
  charged_minor: string | number;
  consent_at: string | Date | null;
  removed_at: string | Date | null;
  created_at: string | Date;
}
const SEL = `SELECT m.id, m.user_id, m.contact_id, c.full_name AS contact_name, m.purpose, m.booking_id, m.status, m.provider, m.payment_ref, m.payment_account_id, m.label, m.purpose_text, m.currency, m.max_charge_minor, m.charged_minor,
  m.consent_text, m.consent_at, m.removed_at, m.created_at FROM saved_payment_methods m LEFT JOIN crm_contacts c ON c.id = m.contact_id AND c.user_id = m.user_id`;
const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);
function toDTO(r: MethodRow): SavedMethodDTO {
  const max = Number(r.max_charge_minor);
  const used = Number(r.charged_minor);
  return {
    id: r.id, contact_id: r.contact_id, contact_name: r.contact_name, purpose: r.purpose, booking_id: r.booking_id, status: r.status, provider: r.provider, label: r.label, purpose_text: r.purpose_text, currency: r.currency,
    max_charge_minor: max, charged_minor: used, available_minor: Math.max(0, max - used), consent_text: r.consent_text, consent_at: iso(r.consent_at), removed_at: iso(r.removed_at), created_at: new Date(r.created_at).toISOString(),
  };
}

async function methodRow(dataId: string, id: string): Promise<MethodRow | null> {
  return queryOne<MethodRow>(`${SEL} WHERE m.id = $1 AND m.user_id = $2`, [id, dataId]);
}
export async function getMethod(dataId: string, id: string): Promise<SavedMethodDTO | null> {
  const r = await methodRow(dataId, id);
  return r ? toDTO(r) : null;
}
export async function listMethods(dataId: string, opts: { contactId?: string | null; includeRemoved?: boolean; limit?: number } = {}): Promise<SavedMethodDTO[]> {
  const params: unknown[] = [dataId];
  let where = "m.user_id = $1";
  if (opts.contactId) {
    params.push(opts.contactId);
    where += ` AND m.contact_id = $${params.length}`;
  }
  if (!opts.includeRemoved) where += ` AND m.status <> 'removed'`;
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 200));
  return (await query<MethodRow>(`${SEL} WHERE ${where} ORDER BY m.created_at DESC LIMIT $${params.length}`, params)).map(toDTO);
}

/** Customer copy is rendered on the server in the language they read it in, and that exact text is what is stored. */
export function consentBundle(lang: string | null | undefined): I18nBundle {
  return getI18n(toLocale(lang ?? "") ?? "en", { scope: "all" });
}

export function cardConsentText(i18n: I18nBundle, m: { max_charge_minor: number; currency: string; purpose_text: string | null }, org: string): string {
  return i18n.t("public.card.consent", { org, max: emailMoney(i18n, m.max_charge_minor, m.currency), purpose: m.purpose_text ?? i18n.t("public.card.purposeGeneral") });
}

/* ── request + save ──────────────────────────────────────────────────── */

export interface CardRequestInput { contactId: string; maxChargeMinor: number; currency: string; bookingId?: string | null; purposeText?: string | null; createdBy?: string | null; notify?: boolean }

/** Ask a customer to save a card. Nothing can be charged until they agree on the public page or in the portal. */
export async function requestCard(dataId: string, input: CardRequestInput): Promise<{ method: SavedMethodDTO; url: string; path: string }> {
  const contact = await queryOne(`SELECT id FROM crm_contacts WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [input.contactId, dataId]);
  if (!contact) throw new PayFlexError("not_found", "Contact not found", 404);
  if (!Number.isInteger(input.maxChargeMinor) || input.maxChargeMinor <= 0) throw new PayFlexError("invalid_amount", "Set the most that may be charged");
  const id = randomUUID();
  await query(
    `INSERT INTO saved_payment_methods (id, user_id, contact_id, purpose, booking_id, status, currency, max_charge_minor, charged_minor, purpose_text, created_by) VALUES ($1,$2,$3,'card_on_file',$4,'requested',$5,$6,0,$7,$8)`,
    [id, dataId, input.contactId, input.bookingId ?? null, input.currency.toUpperCase(), input.maxChargeMinor, input.purposeText?.slice(0, 200) ?? null, input.createdBy ?? null]
  );
  const method = (await getMethod(dataId, id)) as SavedMethodDTO;
  const link = await issueShareToken(dataId, "card_request", id, 30);
  if (input.notify) await sendCardRequest(dataId, method, link.url).catch(() => false);
  return { method, url: link.url, path: link.path };
}

export interface ConsentEvidenceInput { ip?: string | null; ua?: string | null; lang?: string | null }

/** Simulated test card. Real providers keep a card through their own page (`startCardSetup`). */
async function attachSimulated(dataId: string, contactId: string, simulate: "ok" | "decline" | undefined): Promise<SavedMethod> {
  try {
    const { provider, accountId } = await providerFor(dataId);
    if (accountId) throw new PayFlexError("setup_required", "The card has to be saved on the payment provider's page", 409);
    const c = await queryOne<{ full_name: string | null; email: string | null }>(`SELECT full_name, email FROM crm_contacts WHERE id = $1 AND user_id = $2`, [contactId, dataId]);
    const { customerRef } = await provider.createCustomer({ contactId, email: c?.email ?? null, name: c?.full_name ?? "Customer" });
    const { paymentRef } = await provider.attachPaymentMethod({ customerRef, simulate });
    return { providerId: provider.id, accountId: null, customerRef, paymentRef, label: simulate === "decline" ? "Test card (declines)" : "Test card" };
  } catch (err) {
    if (err instanceof PayFlexError) throw err;
    if (err instanceof PaymentsNotSetUpError) throw new PayFlexError("not_available", "Saving a payment method is not available here", 403);
    logger.warn("saving a payment method failed", { err: err instanceof Error ? err.message : String(err) });
    throw new PayFlexError("provider_unavailable", "Saving a payment method is not available right now", 501);
  }
}

/** Open the provider's page for a card. The consent the customer just gave is kept with it and used when the card is saved. */
export async function openCardPage(dataId: string, input: { purpose: "card" | "plan"; targetId: string; contactId: string; currency: string; maxMinor: number; returnUrl: string; consentText: string; evidence: ConsentEvidenceInput }): Promise<{ url: string }> {
  const ok = await canSaveFor(dataId, input.currency, input.contactId);
  if (!ok.supported) throw new PayFlexError(ok.reason ?? "not_available", "A card cannot be saved here", 409);
  try {
    return await startSetup(dataId, {
      purpose: input.purpose, targetId: input.targetId, contactId: input.contactId, currency: input.currency, maxMinor: input.maxMinor, returnUrl: input.returnUrl,
      data: { consent_text: input.consentText, ip: input.evidence.ip ?? null, ua: input.evidence.ua?.slice(0, 500) ?? null, lang: input.evidence.lang ?? null },
    });
  } catch (err) {
    if (err instanceof PaymentsNotSetUpError) throw new PayFlexError("not_available", "Saving a payment method is not available here", 403);
    if (err instanceof PaymentProviderError) throw new PayFlexError(err.outcome === "not_sent" && err.code !== "account_rejected" ? err.code : "provider_unavailable", "Saving a payment method is not available right now", 501);
    throw err;
  }
}

/** The customer agreed to keep a card: a simulated card is saved at once, a real one on the provider's page. */
export async function beginRequestedCard(dataId: string, id: string, opts: ConsentEvidenceInput & { simulate?: "ok" | "decline"; returnUrl: string }): Promise<{ method: SavedMethodDTO; url: string | null }> {
  const m = await getMethod(dataId, id);
  if (!m || m.status !== "requested") throw new PayFlexError("not_open", "This request is no longer open", 409);
  if ((await capabilities(dataId, m.currency)).simulated) return { method: await saveRequestedCard(dataId, id, opts), url: null };
  const text = cardConsentText(consentBundle(opts.lang), m, await businessName(dataId));
  const { url } = await openCardPage(dataId, { purpose: "card", targetId: id, contactId: m.contact_id, currency: m.currency, maxMinor: m.max_charge_minor, returnUrl: opts.returnUrl, consentText: text, evidence: opts });
  return { method: m, url };
}

/** Simulated provider: store the method with the consent the customer saw. Only a `requested` row can be completed, once. */
export async function saveRequestedCard(dataId: string, id: string, opts: ConsentEvidenceInput & { simulate?: "ok" | "decline" }): Promise<SavedMethodDTO> {
  const m = await getMethod(dataId, id);
  if (!m || m.status !== "requested") throw new PayFlexError("not_open", "This request is no longer open", 409);
  const text = cardConsentText(consentBundle(opts.lang), m, await businessName(dataId));
  return completeRequestedCard(dataId, id, { ...opts, consentText: text }, await attachSimulated(dataId, m.contact_id, opts.simulate));
}

export async function completeRequestedCard(dataId: string, id: string, consent: ConsentEvidenceInput & { consentText: string }, a: SavedMethod): Promise<SavedMethodDTO> {
  if (!consent.consentText) throw new PayFlexError("no_consent", "The customer's agreement is missing", 409);
  const flipped = await query<{ id: string }>(
    `UPDATE saved_payment_methods SET status = 'active', provider = $3, payment_ref = $4, label = $5, consent_text = $6, consent_at = NOW(), consent_ip = $7, consent_ua = $8, payment_account_id = $9, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status = 'requested' RETURNING id`,
    [id, dataId, a.providerId, a.paymentRef, a.label ?? "Card", consent.consentText, consent.ip ?? null, consent.ua?.slice(0, 500) ?? null, a.accountId]
  );
  if (flipped.length === 0) throw new PayFlexError("not_open", "This request is no longer open", 409);
  const m = (await getMethod(dataId, id)) as SavedMethodDTO;
  await emitEvent(dataId, { type: "card.saved", entity: "saved_payment_method", entityId: id, data: { contact_id: m.contact_id, max_charge_minor: m.max_charge_minor, currency: m.currency, booking_id: m.booking_id } });
  return m;
}

/** Method saved as part of accepting a payment plan. `method` comes from the provider's page; without it a simulated card is used. */
export async function savePlanMethod(dataId: string, input: { contactId: string; currency: string; maxMinor: number; consentText: string; evidence: ConsentEvidenceInput; simulate?: "ok" | "decline"; method?: SavedMethod }): Promise<string> {
  const a = input.method ?? (await attachSimulated(dataId, input.contactId, input.simulate));
  const id = randomUUID();
  await query(
    `INSERT INTO saved_payment_methods (id, user_id, contact_id, purpose, status, provider, payment_ref, label, currency, max_charge_minor, charged_minor, consent_text, consent_at, consent_ip, consent_ua, payment_account_id)
     VALUES ($1,$2,$3,'payment_plan','active',$4,$5,$6,$7,$8,0,$9,NOW(),$10,$11,$12)`,
    [id, dataId, input.contactId, a.providerId, a.paymentRef, a.label ?? "Card", input.currency, input.maxMinor, input.consentText, input.evidence.ip ?? null, input.evidence.ua?.slice(0, 500) ?? null, a.accountId]
  );
  return id;
}

/** Provider, account and reference of an active method; null once removed. */
export async function chargeableMethod(dataId: string, id: string | null): Promise<{ provider: string; accountId: string | null; paymentRef: string } | null> {
  if (!id) return null;
  const r = await queryOne<{ provider: string | null; payment_ref: string | null; payment_account_id: string | null }>(`SELECT provider, payment_ref, payment_account_id FROM saved_payment_methods WHERE id = $1 AND user_id = $2 AND status = 'active'`, [id, dataId]);
  return r?.provider && r.payment_ref ? { provider: r.provider, accountId: r.payment_account_id, paymentRef: r.payment_ref } : null;
}

/** Remove a saved method (customer or staff). The provider reference is erased, so it can never be charged again. */
export async function removeMethod(dataId: string, id: string, by: string, contactId?: string): Promise<SavedMethodDTO> {
  const row = await queryOne<{ id: string; contact_id: string }>(
    `UPDATE saved_payment_methods SET status = 'removed', payment_ref = NULL, removed_at = NOW(), removed_by = $3, updated_at = NOW()
      WHERE id = $1 AND user_id = $2 AND status IN ('active', 'requested') AND ($4::text IS NULL OR contact_id = $4) RETURNING id, contact_id`,
    [id, dataId, by, contactId ?? null]
  );
  if (!row) throw new PayFlexError("not_found", "Saved card not found", 404);
  // Plans that used it carry on with pay links.
  if (await tableExists("payment_plans")) await query(`UPDATE payment_plans SET method_id = NULL, autopay = FALSE, updated_at = NOW() WHERE user_id = $1 AND method_id = $2`, [dataId, id]);
  await emitEvent(dataId, { type: "card.removed", entity: "saved_payment_method", entityId: id, data: { contact_id: row.contact_id, by } });
  return (await getMethod(dataId, id)) as SavedMethodDTO;
}

/* ── charge ──────────────────────────────────────────────────────────── */

export const CHARGE_KINDS = ["no_show", "late_cancel", "other"] as const;
export type ChargeKind = (typeof CHARGE_KINDS)[number];
export interface CardChargeDTO { id: string; method_id: string; contact_id: string; booking_id: string | null; invoice_id: string | null; kind: string; amount_minor: number; currency: string; reason: string; status: "claimed" | "succeeded" | "failed"; error: string | null; created_by: string | null; created_at: string }
interface ChargeRow extends Omit<CardChargeDTO, "amount_minor" | "created_at"> { user_id: string; amount_minor: string | number; attempts: number; created_at: string | Date }
const CCOLS = "id, user_id, method_id, contact_id, booking_id, invoice_id, kind, amount_minor, currency, reason, status, attempts, error, created_by, created_at";
const toCharge = (r: ChargeRow): CardChargeDTO => ({ id: r.id, method_id: r.method_id, contact_id: r.contact_id, booking_id: r.booking_id, invoice_id: r.invoice_id, kind: r.kind, amount_minor: Number(r.amount_minor), currency: r.currency, reason: r.reason, status: r.status, error: r.error, created_by: r.created_by, created_at: new Date(r.created_at).toISOString() });

export async function listCharges(dataId: string, opts: { methodId?: string | null; limit?: number } = {}): Promise<CardChargeDTO[]> {
  const rows = await query<ChargeRow>(
    `SELECT ${CCOLS} FROM card_charges WHERE user_id = $1 AND ($2::text IS NULL OR method_id = $2) ORDER BY created_at DESC LIMIT $3`,
    [dataId, opts.methodId ?? null, Math.min(Math.max(opts.limit ?? 50, 1), 200)]
  );
  return rows.map(toCharge);
}

export interface ChargeInput { methodId: string; kind: ChargeKind; amountMinor: number; reason: string; bookingId?: string | null; actor: string; /** Client key: a repeat of the same request returns the first charge. */ requestKey?: string | null; /** The earlier identical fee the person was shown and chose to charge again. */ confirmRepeatOf?: string | null }

/** How long an identical "other" fee for the same customer is questioned before it goes through. */
export const REPEAT_WINDOW_MS = 60 * 60 * 1000;
const sameWords = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * An "other" fee has no appointment to tie it to, so another tab or device could charge it a second time under its own
 * request key. The same amount for the same reason, charged to the same customer a short while ago, needs a yes that
 * names that charge. Must run inside the charge's transaction.
 */
async function refuseUnconfirmedRepeat(client: { query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }> }, dataId: string, m: { id: string; contact_id: string | null; currency: string }, input: ChargeInput, reason: string, dedupe: string): Promise<void> {
  // One customer's charges take turns: of two sent at the same moment, the later one sees the earlier.
  await client.query(`UPDATE saved_payment_methods SET updated_at = NOW() WHERE user_id = $1 AND (id = $2 OR contact_id = $3)`, [dataId, m.id, m.contact_id]);
  // The same request arriving again is answered with its own charge, not questioned.
  if ((await client.query(`SELECT 1 FROM card_charges WHERE user_id = $1 AND dedupe_key = $2`, [dataId, dedupe])).rows.length > 0) return;
  const recent = (await client.query(
    `SELECT id, amount_minor, currency, reason, created_at FROM card_charges
      WHERE user_id = $1 AND kind = 'other' AND (contact_id = $2 OR method_id = $3) AND amount_minor = $4 AND currency = $5 AND created_at > $6
        AND (status IN ('claimed', 'succeeded') OR error = 'authentication_required')
      ORDER BY created_at DESC, id DESC LIMIT 50`,
    [dataId, m.contact_id, m.id, input.amountMinor, m.currency, new Date(Date.now() - REPEAT_WINDOW_MS).toISOString()]
  )).rows as Array<{ id: string; amount_minor: string | number; currency: string; reason: string; created_at: string | Date }>;
  const last = recent.find((r) => sameWords(r.reason) === sameWords(reason));
  if (!last || input.confirmRepeatOf === last.id) return;
  throw new PayFlexError("repeat_charge", `This customer was already charged ${fmtMoney(Number(last.amount_minor), last.currency)} for the same reason a short while ago. Confirm to charge it again.`, 409, {
    previous: { id: last.id, created_at: new Date(last.created_at).toISOString(), amount_minor: Number(last.amount_minor), currency: last.currency },
  });
}

/** Staff charge of a saved card, with a reason. A booking is charged at most once per kind. */
export async function chargeCard(dataId: string, input: ChargeInput): Promise<CardChargeDTO> {
  const m = await methodRow(dataId, input.methodId);
  if (!m || m.purpose !== "card_on_file") throw new PayFlexError("not_found", "Saved card not found", 404);
  if (m.status !== "active") throw new PayFlexError("not_active", "This card is not on file any more", 409);
  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) throw new PayFlexError("invalid_amount", "Enter an amount");
  if (input.reason.trim().length < 3) throw new PayFlexError("reason_required", "Say why the card is charged");
  const bookingId = input.bookingId ?? m.booking_id;
  if (bookingId) {
    const b = await queryOne<{ contact_id: string | null }>(`SELECT contact_id FROM bookings WHERE id = $1 AND user_id = $2`, [bookingId, dataId]);
    if (!b || (b.contact_id && b.contact_id !== m.contact_id)) throw new PayFlexError("not_found", "Booking not found", 404);
  }
  if (input.kind !== "other" && !bookingId) throw new PayFlexError("booking_required", "Choose the appointment this fee is for");
  if (m.provider === "simulated" && !simulatedPaymentsAllowed()) throw new PayFlexError("not_available", "Simulated payments are off here", 403);
  try {
    if (!(await providerForAccount(dataId, m.payment_account_id, m.provider)).provider.configured()) throw new PayFlexError("provider_unavailable", "The payment provider is not set up", 501);
  } catch (err) {
    if (err instanceof PaymentProviderError) throw new PayFlexError("provider_unavailable", err.message, 501);
    throw err;
  }

  const id = randomUUID();
  const dedupe = input.kind !== "other" ? `${input.kind}:${bookingId}` : `req:${input.requestKey ?? id}`;
  const reason = input.reason.trim().slice(0, 500);
  const existing = async () => queryOne<ChargeRow>(`SELECT ${CCOLS} FROM card_charges WHERE user_id = $1 AND dedupe_key = $2`, [dataId, dedupe]);
  try {
    // One transaction: the limit the customer agreed to (enforced by the database) and the one charge per appointment.
    await withRetry(() =>
      transaction(async (client) => {
        if (input.kind === "other") await refuseUnconfirmedRepeat(client, dataId, m, input, reason, dedupe);
        const claimed = await client.query(
          `UPDATE saved_payment_methods SET charged_minor = charged_minor + $3, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'active' AND charged_minor + $3 <= max_charge_minor RETURNING id`,
          [m.id, dataId, input.amountMinor]
        );
        if (claimed.rows.length === 0) throw new PayFlexError("over_limit", "That is more than the customer agreed to", 409);
        await client.query(
          `INSERT INTO card_charges (id, user_id, method_id, contact_id, booking_id, kind, dedupe_key, amount_minor, currency, reason, status, attempts, created_by, claimed_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'claimed',0,$11,NOW())`,
          [id, dataId, m.id, m.contact_id, bookingId, input.kind, dedupe, input.amountMinor, m.currency, reason, input.actor]
        );
      })
    );
  } catch (err) {
    const dup = await existing();
    if (dup && (isUniqueViolation(err) || err instanceof PayFlexError)) {
      if (input.kind === "other") {
        // The same key with something changed is not a repeat: answering with the first charge would read as "charged".
        if (dup.method_id !== m.id || Number(dup.amount_minor) !== input.amountMinor) {
          throw new PayFlexError("request_reused", `A charge of ${fmtMoney(Number(dup.amount_minor), dup.currency)} was already sent from this window. Close it and check the list before charging again.`, 409);
        }
        return toCharge(dup);
      }
      throw new PayFlexError("already_charged", "This appointment was already charged", 409);
    }
    throw err;
  }
  const row = (await queryOne<ChargeRow>(`SELECT ${CCOLS} FROM card_charges WHERE id = $1`, [id])) as ChargeRow;
  return toCharge(await driveCharge(row, { paymentRef: m.payment_ref, provider: m.provider, accountId: m.payment_account_id }));
}

/** Run a claimed charge to an outcome. Re-entrant: every step keys off ids already stored on the row. */
async function driveCharge(c: ChargeRow, method?: { paymentRef: string | null; provider: string | null; accountId: string | null }): Promise<ChargeRow> {
  const dataId = c.user_id;
  const amount = Number(c.amount_minor);
  const label = c.kind === "no_show" ? "Missed appointment fee" : c.kind === "late_cancel" ? "Late cancellation fee" : "Agreed fee";
  let invoiceId = c.invoice_id;
  if (!invoiceId) {
    const inv = await createInvoice(dataId, { contact_id: c.contact_id, currency: c.currency, items: [{ description: `${label}: ${c.reason}`.slice(0, 300), qty: 1, unit_minor: amount, tax_rate_bp: 0 }], due_at: new Date().toISOString(), terms_days: 0 });
    invoiceId = inv.id;
    await query(`UPDATE card_charges SET invoice_id = $2 WHERE id = $1 AND invoice_id IS NULL`, [c.id, invoiceId]);
  }
  const inv = await getInvoice(dataId, invoiceId);
  if (!inv) throw new Error("charge invoice missing");
  // Org tax settings may add tax to a line; the customer is charged exactly what they agreed to, never more.
  const charge = Math.min(amount, inv.total_minor > 0 ? inv.total_minor : amount);
  const src = method ?? (await queryOne<{ payment_ref: string | null; provider: string | null; payment_account_id: string | null }>(`SELECT payment_ref, provider, payment_account_id FROM saved_payment_methods WHERE id = $1 AND user_id = $2`, [c.method_id, dataId]).then((r) => (r ? { paymentRef: r.payment_ref, provider: r.provider, accountId: r.payment_account_id } : null)));
  // Removed meanwhile: an earlier try may still have gone out, and only its own row knows.
  const started = src?.paymentRef ? null : await queryOne(`SELECT id FROM payment_charges WHERE user_id = $1 AND charge_key = $2`, [dataId, c.id]);
  if (!src || (!src.paymentRef && !started)) return failCharge(c, invoiceId, "card_removed");
  const res = await chargeSavedOnce({ dataId, key: c.id, source: { kind: "card", id: c.id }, invoiceId, accountId: src.accountId, providerId: src.provider, paymentRef: src.paymentRef ?? "", amountMinor: charge, currency: c.currency, description: label });
  if (res.outcome === "unknown" || res.outcome === "busy") {
    // Keep the claim; the sweep asks again under the same key.
    await query(`UPDATE card_charges SET attempts = attempts + 1, error = 'outcome_unknown', claimed_at = NOW(), updated_at = NOW() WHERE id = $1 AND status = 'claimed'`, [c.id]);
    return { ...c, invoice_id: invoiceId, error: "outcome_unknown" };
  }
  if (res.outcome !== "succeeded") return failCharge(c, invoiceId, res.outcome === "superseded" ? "declined" : res.error);
  await query(`UPDATE invoices SET status = 'sent', sent_at = COALESCE(sent_at, NOW()), reminder_count = 99, updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'draft'`, [invoiceId, dataId]);
  await recordPayment({ invoiceId, provider: res.providerId, providerRef: res.providerRef, amountMinor: charge, currency: c.currency, accountId: res.accountId });
  const done = await queryOne<ChargeRow>(`UPDATE card_charges SET status = 'succeeded', provider_ref = $2, error = NULL, updated_at = NOW() WHERE id = $1 AND status = 'claimed' RETURNING ${CCOLS}`, [c.id, res.providerRef]);
  if (!done) return (await queryOne<ChargeRow>(`SELECT ${CCOLS} FROM card_charges WHERE id = $1`, [c.id])) ?? c;
  await emitEvent(dataId, { type: "card.charged", entity: "card_charge", entityId: c.id, data: { contact_id: c.contact_id, booking_id: c.booking_id, invoice_id: invoiceId, amount_minor: charge, currency: c.currency, kind: c.kind, reason: c.reason } });
  await sendCardCharged(dataId, { id: c.id, contact_id: c.contact_id, amount_minor: charge, currency: c.currency, reason: c.reason }).catch(() => false);
  return done;
}

async function failCharge(c: ChargeRow, invoiceId: string | null, error: string): Promise<ChargeRow> {
  // The bank wants the customer to confirm: the invoice stays and they get its link, so the fee keeps its key.
  const byLink = error === "authentication_required" && Boolean(invoiceId);
  // Otherwise the dedupe key is released so the fee can be tried again later (for example with a new card).
  const flipped = await queryOne<ChargeRow>(`UPDATE card_charges SET status = 'failed', error = $2, dedupe_key = CASE WHEN $3::boolean THEN dedupe_key ELSE 'failed:' || id END, updated_at = NOW() WHERE id = $1 AND status = 'claimed' RETURNING ${CCOLS}`, [c.id, error.slice(0, 300), byLink]);
  if (flipped && byLink && invoiceId) {
    await query(`UPDATE saved_payment_methods SET charged_minor = charged_minor - $2, updated_at = NOW() WHERE id = $1 AND charged_minor >= $2`, [c.method_id, Number(c.amount_minor)]);
    const { sendInvoice } = await import("@/lib/money/invoices");
    await sendInvoice(c.user_id, invoiceId, {}).catch((err: unknown) => logger.warn("invoice for an unconfirmed card charge was not sent", { invoice_id: invoiceId, err: err instanceof Error ? err.message : String(err) }));
    return flipped;
  }
  if (flipped) {
    await query(`UPDATE saved_payment_methods SET charged_minor = charged_minor - $2, updated_at = NOW() WHERE id = $1 AND charged_minor >= $2`, [c.method_id, Number(c.amount_minor)]);
    if (invoiceId) await voidInvoice(c.user_id, invoiceId).catch(() => undefined);
    if (invoiceId) await recomputeInvoiceStatus(invoiceId).catch(() => undefined);
  }
  return flipped ?? c;
}

/** Cron: finish charges whose outcome was not recorded (same idempotency key, at most 5 tries, then a person decides). */
export async function resumeCardCharges(limit = 50, now: Date = new Date()): Promise<{ resumed: number }> {
  if (!(await tableExists("card_charges"))) return { resumed: 0 };
  const rows = await query<ChargeRow>(`SELECT ${CCOLS} FROM card_charges WHERE status = 'claimed' AND claimed_at < $1 AND (attempts < 5 OR EXISTS (SELECT 1 FROM payment_charges p WHERE p.user_id = card_charges.user_id AND p.charge_key = card_charges.id AND p.status IN ('succeeded', 'failed'))) ORDER BY claimed_at ASC LIMIT $2`, [new Date(now.getTime() - 10 * 60_000).toISOString(), limit]);
  let resumed = 0;
  for (const r of rows) {
    const mine = await query<{ id: string }>(`UPDATE card_charges SET claimed_at = $2 WHERE id = $1 AND status = 'claimed' AND attempts = $3 AND claimed_at < $2 RETURNING id`, [r.id, now.toISOString(), r.attempts]);
    if (mine.length === 0) continue;
    try {
      await driveCharge(r);
      resumed++;
    } catch (err) {
      logger.error("card charge resume failed", { charge_id: r.id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  return { resumed };
}
