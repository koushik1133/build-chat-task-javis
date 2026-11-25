import { createHash, randomInt, randomUUID, timingSafeEqual } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { businessName, declineQuote, getQuoteById, quoteIsExpired, type QuoteDTO } from "./quotes";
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
  await enqueueNotification(owner, {
    channel: "email",
    recipient: email,
    subject: mail.subject,
    body: mail.body,
    data: { kind: "quote_otp", quote_id: quoteId, number: q.number, purpose, locale },
  });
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
  if (Number(row.otp_attempts) >= OTP_MAX_ATTEMPTS) throw new Error("Too many attempts; request a new code");
  const expected = hashOtp(quoteId, email, otp, purpose);
  const good = expected.length === row.otp_hash.length && timingSafeEqual(Buffer.from(expected), Buffer.from(row.otp_hash));
  if (!good) {
    await query(`UPDATE quote_acceptances SET otp_attempts = otp_attempts + 1 WHERE id = $1`, [row.id]);
    throw new Error("Incorrect verification code");
  }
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
  await query(`UPDATE quotes SET status = 'accepted', accepted_at = NOW(), updated_at = NOW() WHERE id = $1`, [quoteId]);

  let invoiceId: string | null = null;
  let depositUrl: string | null = null;
  const owner = await ownerOf(quoteId);
  if (owner) {
    // E-sign: fingerprint the unsigned document, render the stamped copy and store both hashes + the typed signature.
    try {
      await fingerprintAcceptance(owner, q, row.id, (input.signatureText ?? input.name).trim().slice(0, 200) || input.name);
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
      const { requestQuoteDeposit } = await import("@/lib/payment-plans/hooks");
      depositUrl = await requestQuoteDeposit(owner, q, invoiceId, input.email);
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
      body: `${input.name} (${input.email}) accepted quote ${q.number}.${invoiceId ? " A draft invoice was created." : ""}`,
      data: { kind: "quote_accepted", quote_id: quoteId, invoice_id: invoiceId },
    }).catch(() => undefined);
  }
  const out = await getQuoteById(quoteId);
  return { quote: out ?? q, invoiceId, depositUrl };
}
