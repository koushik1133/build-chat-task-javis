import { createHash, randomInt, randomUUID, timingSafeEqual } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { sendNow } from "@/lib/notifications/immediate";
import { rateLimitAsync } from "@/lib/request-limits";
import { businessName, declineQuote, getQuote, getQuoteById, quoteIsExpired, type QuoteDTO } from "./quotes";
import { createInvoiceFromQuote } from "./invoices";
import { reserveForQuote } from "@/lib/inventory/stock";
import { fingerprintAcceptance } from "@/lib/pdf/documents";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { recipientI18n } from "./email-locale";

/**
 * Public quote acceptance: email OTP (6 digits, sha256-hashed, 10 min, 5
 * attempts) then an accept call that snapshots the consent (terms version +
 * text, IP, UA) so what the client agreed to is provable later.
 */

export const OTP_TTL_MS = 10 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
/** Guesses for one quote and address in a day, across all the codes sent. */
export const OTP_TRIES_PER_DAY = 25;
/** Codes one quote may ask for in ten minutes, over all addresses. */
export const OTP_REQUESTS_PER_QUOTE = 10;
export const CODE_NOT_SENT = "We could not email your code just now. Please try again in a few minutes, or contact the business that sent you this link.";

export type OtpPurpose = "accept" | "decline";
export const OTP_PURPOSES: readonly OtpPurpose[] = ["accept", "decline"];

/** Purpose is part of the hash, so an accept code can never be replayed to decline (or vice versa). */
export function hashOtp(quoteId: string, email: string, otp: string, purpose: OtpPurpose = "accept"): string {
  return createHash("sha256").update(`${quoteId}:${email.toLowerCase()}:${purpose}:${otp}`, "utf8").digest("hex");
}

function assertAcceptable(q: QuoteDTO): void {
  if (q.status === "accepted") throw new Error("This quote has already been accepted");
  if (q.status === "declined") throw new Error("This quote was declined");
  if (q.status === "draft") throw new Error("This quote has not been sent yet");
  if (quoteIsExpired(q) || q.status === "expired") throw new Error("This quote has expired");
}

/**
 * Recipient binding: when the share link was issued to a specific email, the
 * OTP flow must use that address. `null`/undefined keeps the legacy behaviour
 * (any email may request a code for the link).
 */
export function assertRecipientMatches(email: string, recipient: string | null | undefined): void {
  if (!recipient) return;
  if (email.trim().toLowerCase() !== recipient.trim().toLowerCase()) {
    throw new Error("This link was sent to a different email address. Use the address the quote was emailed to.");
  }
}

export async function requestAcceptanceOtp(quoteId: string, email: string, purpose: OtpPurpose = "accept", recipient: string | null = null): Promise<{ ok: true; expiresAt: string }> {
  assertRecipientMatches(email, recipient);
  const q = await getQuoteById(quoteId);
  if (!q) throw new Error("Quote not found");
  assertAcceptable(q);
  // Codes skip the workspace's daily email limit, so a quote link has a limit of its own, whatever address is typed in.
  if (!(await rateLimitAsync(`quote-otp:${quoteId}`, OTP_REQUESTS_PER_QUOTE, OTP_TTL_MS)).allowed) throw new Error("Too many code requests; please wait a few minutes and try again");
  const otp = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();
  // One live challenge per quote+version+email: replace prior pending rows.
  await query(
    `DELETE FROM quote_acceptances WHERE quote_id = $1 AND accepted_at IS NULL AND lower(accepted_email) = lower($2) AND COALESCE(purpose, 'accept') = $3`,
    [quoteId, email, purpose]
  );
  await query(
    `INSERT INTO quote_acceptances (id, quote_id, version, otp_hash, otp_expires_at, otp_attempts, accepted_email, purpose)
     VALUES ($1, $2, $3, $4, $5, 0, $6, $7)`,
    [randomUUID(), quoteId, q.current_version, hashOtp(quoteId, email, otp, purpose), expiresAt, email, purpose]
  );
  const owner = await ownerOf(quoteId);
  if (!owner) throw new Error("Quote not found");
  const from = await businessName(owner);
  const { locale } = await recipientI18n(owner, { email });
  const action = emailText(purpose === "decline" ? "email.quoteOtp.actionDecline" : "email.quoteOtp.actionAccept", locale);
  const mail = renderEmail("quoteOtp", locale, { action, number: q.number, from, code: otp });
  // The code lasts ten minutes, so it cannot wait for the background worker.
  const sent = await sendNow(owner, {
    channel: "email",
    recipient: email,
    subject: mail.subject,
    body: mail.body,
    data: { kind: "quote_otp", quote_id: quoteId, number: q.number, purpose, locale },
  });
  if (!sent) throw new Error(CODE_NOT_SENT);
  return { ok: true, expiresAt };
}

async function ownerOf(quoteId: string): Promise<string | null> {
  const r = await queryOne<{ user_id: string }>(`SELECT user_id FROM quotes WHERE id = $1`, [quoteId]);
  return r?.user_id ?? null;
}

/**
 * Check a pending challenge for (quote, email, purpose). Throws a human
 * message on any failure and increments the attempt counter on a wrong code.
 * Returns the challenge row id (callers finalise or clear it).
 */
export async function verifyOtp(quoteId: string, email: string, otp: string, purpose: OtpPurpose, currentVersion: number, recipient: string | null = null): Promise<{ id: string }> {
  assertRecipientMatches(email, recipient);
  const row = await queryOne<{ id: string; otp_hash: string | null; otp_expires_at: string | null; otp_attempts: number; version: number }>(
    `SELECT id, otp_hash, otp_expires_at, otp_attempts, version FROM quote_acceptances
      WHERE quote_id = $1 AND accepted_at IS NULL AND lower(accepted_email) = lower($2) AND COALESCE(purpose, 'accept') = $3
      ORDER BY created_at DESC LIMIT 1`,
    [quoteId, email, purpose]
  );
  if (!row || !row.otp_hash) throw new Error("Request a verification code first");
  if (Number(row.version) !== currentVersion) throw new Error("The quote changed since the code was sent; request a new code");
  if (row.otp_expires_at && new Date(row.otp_expires_at).getTime() < Date.now()) throw new Error("Verification code expired; request a new one");
  // A new code starts a new count, so guesses are also counted per quote and address over the day.
  if (!(await rateLimitAsync(`quote-otp-try:${quoteId}:${email.trim().toLowerCase()}`, OTP_TRIES_PER_DAY, 86_400_000)).allowed) throw new Error("Too many attempts; please try again tomorrow or contact the business");
  // The guess is counted before the code is compared, so guesses sent at the same moment cannot share one count.
  const claimed = await queryOne<{ id: string }>(`UPDATE quote_acceptances SET otp_attempts = otp_attempts + 1 WHERE id = $1 AND otp_attempts < $2 RETURNING id`, [row.id, OTP_MAX_ATTEMPTS]);
  if (!claimed) throw new Error("Too many attempts; request a new code");
  const expected = hashOtp(quoteId, email, otp, purpose);
  const good = expected.length === row.otp_hash.length && timingSafeEqual(Buffer.from(expected), Buffer.from(row.otp_hash));
  if (!good) throw new Error("Incorrect verification code");
  return { id: row.id };
}

export interface DeclineInput { otp: string; email: string; reason: string | null; recipient?: string | null }

/** Public decline: same OTP gate as accept (purpose = decline), then the regular decline path. */
export async function declineQuoteVerified(quoteId: string, input: DeclineInput): Promise<{ quote: QuoteDTO }> {
  const q = await getQuoteById(quoteId);
  if (!q) throw new Error("Quote not found");
  assertAcceptable(q);
  const row = await verifyOtp(quoteId, input.email, input.otp, "decline", q.current_version, input.recipient ?? null);
  // Consume the challenge so the code cannot be replayed.
  await query(`DELETE FROM quote_acceptances WHERE id = $1`, [row.id]);
  const out = await declineQuote(null, quoteId, input.reason, { by: "client" });
  return { quote: out.quote };
}

export interface AcceptInput {
  otp: string;
  name: string;
  email: string;
  ip: string | null;
  userAgent: string | null;
  /** Typed e-signature (defaults to `name`); stored alongside the document fingerprints. */
  signatureText?: string | null;
  /** Email the share link was bound to (share_tokens.recipient); null = unbound legacy link. */
  recipient?: string | null;
}

export async function acceptQuote(quoteId: string, input: AcceptInput): Promise<{ quote: QuoteDTO; invoiceId: string | null; depositUrl: string | null }> {
  const q = await getQuoteById(quoteId);
  if (!q) throw new Error("Quote not found");
  assertAcceptable(q);

  const row = await verifyOtp(quoteId, input.email, input.otp, "accept", q.current_version, input.recipient ?? null);

  await query(
    `UPDATE quote_acceptances
        SET accepted_at = NOW(), accepted_name = $2, accepted_email = $3, consent_terms_version = $4, consent_terms_text = $5,
            ip = $6, user_agent = $7, otp_hash = NULL
      WHERE id = $1`,
    [row.id, input.name, input.email, q.terms_version, q.terms_text, input.ip, input.userAgent?.slice(0, 500) ?? null]
  );
  // One acceptance wins: the client pressing twice, or a person at the business marking it accepted at the same moment,
  // must not reserve stock, draft an invoice or ask for a deposit twice.
  const claimed = await query<{ id: string }>(
    `UPDATE quotes SET status = 'accepted', accepted_at = NOW(), updated_at = NOW() WHERE id = $1 AND status NOT IN ('accepted', 'declined', 'draft', 'expired') RETURNING id`,
    [quoteId]
  );
  if (claimed.length === 0) throw new Error("This quote has already been accepted or can no longer be accepted");

  const done = await afterAcceptance(quoteId, q, row.id, { name: input.name, email: input.email, signature: (input.signatureText ?? input.name).trim().slice(0, 200) || input.name, how: "online" });
  const out = await getQuoteById(quoteId);
  return { quote: out ?? q, invoiceId: done.invoiceId, depositUrl: done.depositUrl };
}

/**
 * What follows an accepted quote, however it was accepted: the signed copy is fingerprinted, stock is reserved,
 * the invoice is drafted, a deposit is asked for, the deal is won and the owner is told. Each step stands alone:
 * the quote stays accepted when one fails.
 */
async function afterAcceptance(
  quoteId: string,
  q: QuoteDTO,
  acceptanceId: string,
  who: { name: string; email: string | null; signature: string; how: "online" | "by_staff" }
): Promise<{ invoiceId: string | null; depositUrl: string | null }> {
  let invoiceId: string | null = null;
  let depositUrl: string | null = null;
  const owner = await ownerOf(quoteId);
  if (owner) {
    // E-sign: fingerprint the unsigned document, render the stamped copy and store both hashes + the typed signature.
    try {
      await fingerprintAcceptance(owner, q, acceptanceId, who.signature);
    } catch (err) {
      console.error("[acceptance] document fingerprint failed", err);
    }
    try {
      await reserveForQuote(owner, quoteId, q.items);
    } catch (err) {
      // Insufficient stock or DB error: the quote stays accepted; surface to the owner via logs.
      console.error("[acceptance] stock reservation failed", err);
    }
    try {
      const inv = await createInvoiceFromQuote(owner, quoteId);
      invoiceId = inv.id;
    } catch (err) {
      console.error("[acceptance] auto-invoice failed", err);
    }
    try {
      // A deposit request is emailed to whoever accepted; a phone agreement with no address on file has no one to email.
      if (who.email) {
        const { requestQuoteDeposit } = await import("@/lib/payment-plans/hooks");
        depositUrl = await requestQuoteDeposit(owner, q, invoiceId, who.email);
      }
    } catch (err) {
      console.error("[acceptance] deposit request failed", err);
    }
    try {
      // The deal this quote belongs to is won (the sales sweep retries a failure).
      const { onQuoteAccepted } = await import("@/lib/sales/deals");
      await onQuoteAccepted(owner, quoteId);
    } catch (err) {
      console.error("[acceptance] deal update failed", err);
    }
    await enqueueNotification(owner, {
      channel: "in_app",
      recipient: owner,
      subject: `Quote ${q.number} accepted`,
      body:
        who.how === "by_staff"
          ? `Quote ${q.number} was marked accepted for ${who.name} (agreed by phone or in person).${invoiceId ? " A draft invoice was created." : ""}`
          : `${who.name} (${who.email ?? ""}) accepted quote ${q.number}.${invoiceId ? " A draft invoice was created." : ""}`,
      data: { kind: "quote_accepted", quote_id: quoteId, invoice_id: invoiceId },
    }).catch(() => undefined);
  }
  return { invoiceId, depositUrl };
}

export interface StaffAcceptInput {
  /** Who in the business recorded it (shown on the signed copy). */
  recordedBy: string;
  /** How it was agreed, e.g. "by phone on Monday". Shown on the signed copy. */
  note?: string | null;
}

/**
 * A person at the business records that the customer agreed to a quote without using the online link (by phone, in
 * person). It follows the same path as an online acceptance, so stock is reserved and the invoice is drafted the same
 * way; the signed copy says it was recorded by staff and nothing was verified by code. One person wins when two
 * press it at the same moment.
 */
export async function acceptQuoteByStaff(dataId: string, quoteId: string, input: StaffAcceptInput): Promise<{ quote: QuoteDTO; invoiceId: string | null; depositUrl: string | null }> {
  const q = await getQuote(dataId, quoteId);
  if (!q) throw new Error("Quote not found");
  if (q.status === "accepted") throw new Error("This quote has already been accepted");
  if (q.status === "declined") throw new Error("This quote was declined");
  if (q.status === "expired" || quoteIsExpired(q)) throw new Error("This quote has expired. Move its valid-until date first, then mark it accepted.");
  if (q.items.length === 0) throw new Error("Add at least one line item before marking the quote accepted");
  const name = (q.contact_name ?? "").trim() || "Customer";
  const how = (input.note ?? "").trim().slice(0, 300);
  const text = `Recorded by ${input.recordedBy} on the customer's behalf (agreed by phone or in person; not verified online).${how ? ` ${how}` : ""}${q.terms_text ? `\n\n${q.terms_text}` : ""}`;
  // The claim: only one caller moves the quote to accepted.
  const claimed = await query<{ id: string }>(
    `UPDATE quotes SET status = 'accepted', accepted_at = NOW(), sent_at = COALESCE(sent_at, NOW()), updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status IN ('draft', 'sent', 'viewed') RETURNING id`,
    [quoteId, dataId]
  );
  if (claimed.length === 0) throw new Error("This quote can no longer be accepted");
  const acceptanceId = randomUUID();
  await query(
    `INSERT INTO quote_acceptances (id, quote_id, version, accepted_at, accepted_name, accepted_email, consent_terms_version, consent_terms_text, ip, user_agent, purpose)
     VALUES ($1, $2, $3, NOW(), $4, $5, $6, $7, NULL, $8, 'accept')`,
    [acceptanceId, quoteId, q.current_version, name, q.contact_email ?? "", q.terms_version, text, "recorded by staff"]
  );
  const done = await afterAcceptance(quoteId, q, acceptanceId, { name, email: q.contact_email, signature: `${name} (agreed by phone, recorded by ${input.recordedBy})`.slice(0, 200), how: "by_staff" });
  const out = await getQuoteById(quoteId);
  return { quote: out ?? { ...q, status: "accepted" }, invoiceId: done.invoiceId, depositUrl: done.depositUrl };
}
