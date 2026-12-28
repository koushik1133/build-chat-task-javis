/**
 * Localized view-models for the customer-facing billing/document pages
 * (/p/q, /p/i, /p/pay, /p/plan, /p/credits, /p/sign).
 *
 * Pure and client-safe: no request, no database, no catalog import. Anything
 * that satisfies `DocI18n` works — an `I18nBundle` from `getI18n(locale)` on
 * the server or in tests, or `useDocI18n()` in a client component.
 */
import { PAYMENT_ERROR_KEYS } from "@/lib/payments/reason-keys";
import type { MessageKey } from "@/lib/i18n";
import type { Dir, Locale, TVars } from "@/lib/i18n/core";
import { formatDate, formatNumber, minorDigitsFor, minorToMajor, type DateStyle } from "@/lib/i18n/format";
import type { TaxBreakdownRow } from "@/lib/money/tax";

export interface DocI18n {
  locale: Locale;
  dir: Dir;
  /** Intl/BCP-47 tag used for formatting. */
  tag: string;
  timezone?: string;
  t: (key: MessageKey, vars?: TVars) => string;
}

/* ─── Formatting ─────────────────────────────────────────────────────────── */

/** An amount in its currency's own minor units, in the reader's language. */
export function docMoney(minor: number, currency: string, tag: string): string {
  const code = (currency || "USD").toUpperCase();
  const digits = minorDigitsFor(code);
  const major = minorToMajor(Number(minor) || 0, code);
  try {
    return new Intl.NumberFormat(tag, { style: "currency", currency: code, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(major);
  } catch {
    return `${major.toFixed(digits)} ${code}`;
  }
}

/** Date in the reader's locale. Date-only values (YYYY-MM-DD) keep their calendar day. Empty for null. */
export function docDate(iso: string | null | undefined, i18n: Pick<DocI18n, "tag" | "timezone">, dateStyle: DateStyle = "medium"): string {
  if (!iso) return "";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  return formatDate(iso, i18n.tag, { dateStyle, timeZone: dateOnly ? "UTC" : i18n.timezone });
}

/** Basis points as a localized percentage: 1250 → "12.50%" / "12,50 %". */
export function docPercent(bp: number, tag: string, minimumFractionDigits = 2): string {
  return formatNumber((Number(bp) || 0) / 10_000, tag, { style: "percent", minimumFractionDigits, maximumFractionDigits: 2 });
}

/** "A, B and C" in the reader's language. */
export function docList(names: string[], tag: string): string {
  try {
    return new Intl.ListFormat(tag, { style: "long", type: "conjunction" }).format(names);
  } catch {
    return names.join(", ");
  }
}

const humanize = (s: string) => {
  const h = s.replace(/_/g, " ");
  return h.charAt(0).toUpperCase() + h.slice(1);
};

/** Localized label for a quote/invoice/document/checkout status; unknown statuses are humanized. */
export function docStatusLabel(status: string, t: DocI18n["t"]): string {
  const key = `public.doc.status.${status}`;
  // A translator echoes a key it does not have. Asking it, rather than the catalog, keeps the catalog out of this module.
  const label = t(key as MessageKey);
  return label === key ? humanize(status) : label;
}

/* ─── Errors ─────────────────────────────────────────────────────────────── */

/** A non-2xx answer from a /api/p route: `{ error: code, detail?: message }`. */
export class PublicApiError extends Error {
  constructor(
    readonly code: string,
    readonly detail: string | null
  ) {
    super(detail ?? code);
    this.name = "PublicApiError";
  }
}

/** Known English `detail` messages from the public quote/sign APIs → catalog keys. */
const KNOWN_DETAILS: Array<[string, MessageKey]> = [
  ["This link was sent to a different email address", "public.doc.err.wrongRecipient"],
  ["Request a verification code first", "public.doc.err.requestCodeFirst"],
  ["Verification code expired", "public.doc.err.codeExpired"],
  ["Too many attempts", "public.doc.err.tooManyAttempts"],
  ["Incorrect verification code", "public.doc.err.incorrectCode"],
  ["Too many code requests", "public.doc.err.tooManyCodeRequests"],
  ["We could not email your code", "public.doc.err.codeNotSent"],
  ["The quote changed since the code was sent", "public.doc.err.quoteChanged"],
  ["This quote has already been accepted", "public.doc.err.quoteAccepted"],
  ["This quote was declined", "public.doc.err.quoteDeclined"],
  ["This quote has not been sent yet", "public.doc.err.quoteNotSent"],
  ["This quote has expired", "public.doc.err.quoteExpired"],
  ["Quote not found", "public.doc.err.quoteNotFound"],
  ["You have already signed this document", "public.doc.err.alreadySigned"],
  ["This document has already been fully signed", "public.doc.err.docFullySigned"],
  ["This document was declined", "public.doc.err.docDeclined"],
  ["This document was withdrawn by the sender", "public.doc.err.docWithdrawn"],
  ["This document has not been sent yet", "public.doc.err.docNotSent"],
  ["This document has expired", "public.doc.err.docExpired"],
  ["It is not your turn to sign yet", "public.doc.err.notYourTurn"],
  ["This document can no longer be signed from this link", "public.doc.err.cannotSign"],
  ["This document can no longer be declined from this link", "public.doc.err.cannotDecline"],
];

/**
 * Message for a failed public request in the reader's language. Known codes
 * and server messages are translated; an unknown server message is shown as
 * sent (it is the only specific explanation we have); anything else uses
 * `fallback`.
 */
export function docErrorMessage(err: unknown, t: DocI18n["t"], fallback: MessageKey): string {
  if (err instanceof PublicApiError) {
    if (err.code === "rate_limited") return t("public.doc.err.rateLimited");
    if (err.code === "expired") return t("public.doc.linkExpired");
    if (err.code === "not_found") return t("public.doc.linkInvalid");
    const known = PAYMENT_ERROR_KEYS[err.code];
    if (known) return t(known);
    const detail = err.detail?.trim();
    if (detail) {
      const hit = KNOWN_DETAILS.find(([prefix]) => detail.startsWith(prefix));
      return hit ? t(hit[1]) : detail;
    }
    return t(fallback);
  }
  // fetch() rejects with a TypeError when the network is down.
  if (err instanceof TypeError) return t("public.doc.err.network");
  return t(fallback);
}

/* ─── Line-item table ────────────────────────────────────────────────────── */

export interface DocLineItem {
  description: string;
  qty: number;
  unit_minor: number;
  tax_rate_bp: number;
  tax_rate_id?: string | null;
}

export interface DocTotals {
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
}

export interface ItemsTableView {
  caption: string;
  headers: { description: string; qty: string; unit: string; tax: string; amount: string };
  rows: Array<{ description: string; qty: string; unit: string; tax: string; amount: string }>;
  /** Shown instead of rows when there are none. */
  empty: string | null;
  totals: Array<{ label: string; value: string; strong?: boolean }>;
}

export function buildItemsTableView(
  items: DocLineItem[],
  currency: string,
  totals: DocTotals,
  i18n: DocI18n,
  breakdown?: TaxBreakdownRow[]
): ItemsTableView {
  const { t, tag } = i18n;
  const money = (minor: number) => docMoney(minor, currency, tag);
  const taxRows =
    breakdown && breakdown.length > 0
      ? breakdown.map((b) => ({ label: `${b.name} ${docPercent(b.rate_bp, tag, 0)}`, value: money(b.tax_minor) }))
      : [{ label: t("public.doc.tax"), value: money(totals.tax_minor) }];
  return {
    caption: t("public.doc.items.caption"),
    headers: {
      description: t("public.doc.items.description"),
      qty: t("public.doc.items.qty"),
      unit: t("public.doc.items.unit"),
      tax: t("public.doc.items.tax"),
      amount: t("public.doc.items.amount"),
    },
    rows: items.map((it) => ({
      description: it.description,
      qty: formatNumber(it.qty, tag, { maximumFractionDigits: 4 }),
      unit: money(it.unit_minor),
      tax: it.tax_rate_id ? t("public.doc.items.taxSeeBelow") : docPercent(it.tax_rate_bp, tag),
      amount: money(Math.floor(it.qty * it.unit_minor + 0.5)),
    })),
    empty: items.length === 0 ? t("public.doc.items.empty") : null,
    totals: [
      { label: t("public.doc.subtotal"), value: money(totals.subtotal_minor) },
      ...taxRows,
      { label: t("public.doc.total"), value: money(totals.total_minor), strong: true },
    ],
  };
}

/* ─── Quote ──────────────────────────────────────────────────────────────── */

/** Shape returned by GET /api/p/quotes/[token] (`toPublicQuote`). */
export interface PublicQuoteData extends DocTotals {
  /** Deposit due at acceptance. */
  deposit?: { amount_minor: number; refundable: boolean } | null;
  number: string;
  status: string;
  business: string;
  currency: string;
  items: DocLineItem[];
  valid_until: string | null;
  terms_version: string | null;
  terms_text: string | null;
  notes: string | null;
  contact_name: string | null;
  accepted_at: string | null;
  expired: boolean;
}

export type QuoteStep = "view" | "email" | "otp" | "decline" | "done" | "declined";

export type QuoteState = "accepted" | "declined" | "closed" | "open";

export interface QuoteView {
  lang: string;
  dir: Dir;
  title: string;
  business: string;
  status: string;
  statusLabel: string;
  /** "Prepared for …", "Valid until …" (only the ones that apply). */
  meta: string[];
  downloadLabel: string;
  table: ItemsTableView;
  termsTitle: string | null;
  state: QuoteState;
  /** Heading + text for the response panel when the quote is settled or closed. */
  outcome: { title: string | null; text: string } | null;
  totalFormatted: string;
  labels: {
    respond: string;
    readyTitle: string;
    readyText: string;
    accept: string;
    decline: string;
    declineTitle: string;
    declineText: string;
    yourEmail: string;
    emailHint: string;
    emailPlaceholder: string;
    reason: string;
    reasonHint: string;
    sendDeclineCode: string;
    sendCode: string;
    resendCode: string;
    cancel: string;
    otp: string;
    declineQuote: string;
    fullName: string;
    signature: string;
    signatureHint: string;
    signaturePlaceholder: string;
    agree: string;
    signAndAccept: string;
  };
}

/** Everything the public quote page shows, localized for `i18n`. `step` is the page's local flow state. */
export function buildQuoteView(quote: PublicQuoteData, i18n: DocI18n, step: QuoteStep = "view"): QuoteView {
  const { t, tag } = i18n;
  const status = quote.expired && quote.status !== "accepted" ? "expired" : quote.status;
  const accepted = step === "done" || quote.status === "accepted";
  const declined = !accepted && (step === "declined" || quote.status === "declined");
  const canAct = !quote.expired && !["accepted", "declined", "expired", "draft"].includes(quote.status);
  const state: QuoteState = accepted ? "accepted" : declined ? "declined" : canAct ? "open" : "closed";
  const total = docMoney(quote.total_minor, quote.currency, tag);
  const business = quote.business;

  const meta: string[] = [];
  if (quote.contact_name) meta.push(t("public.quote.preparedFor", { name: quote.contact_name }));
  if (quote.valid_until) meta.push(t("public.quote.validUntil", { date: docDate(quote.valid_until, i18n) }));

  const outcome =
    state === "accepted"
      ? {
          title: t("public.quote.acceptedTitle"),
          text: [quote.accepted_at ? t("public.quote.acceptedOn", { date: docDate(quote.accepted_at, i18n) }) : "", t("public.quote.acceptedText", { business })]
            .filter(Boolean)
            .join(" "),
        }
      : state === "declined"
        ? { title: t("public.quote.declinedTitle"), text: t("public.quote.declinedText", { business }) }
        : state === "closed"
          ? { title: null, text: t("public.quote.closedText", { business }) }
          : null;

  return {
    lang: tag,
    dir: i18n.dir,
    title: t("public.quote.titleNumbered", { number: quote.number }),
    business,
    status,
    statusLabel: docStatusLabel(status, t),
    meta,
    downloadLabel: accepted ? t("public.quote.downloadSignedPdf") : t("public.quote.downloadPdf"),
    table: buildItemsTableView(quote.items, quote.currency, quote, i18n),
    termsTitle: quote.terms_text ? (quote.terms_version ? t("public.quote.termsVersioned", { version: quote.terms_version }) : t("public.quote.terms")) : null,
    state,
    outcome,
    totalFormatted: total,
    labels: {
      respond: t("public.quote.respondLabel"),
      readyTitle: t("public.quote.readyTitle"),
      readyText: t("public.quote.readyText", { total }),
      accept: t("public.quote.accept"),
      decline: t("public.quote.decline"),
      declineTitle: t("public.quote.declineTitle"),
      declineText: t("public.quote.declineText"),
      yourEmail: t("public.doc.yourEmail"),
      emailHint: t("public.quote.emailHint"),
      emailPlaceholder: t("public.doc.emailPlaceholder"),
      reason: t("public.doc.reasonOptional"),
      reasonHint: t("public.quote.declineReasonHint"),
      sendDeclineCode: t("public.quote.sendDeclineCode"),
      sendCode: t("public.doc.sendCode"),
      resendCode: t("public.doc.resendCode"),
      cancel: t("common.cancel"),
      otp: t("public.doc.otpLabel"),
      declineQuote: t("public.quote.declineQuote"),
      fullName: t("public.quote.fullName"),
      signature: t("public.quote.signatureLabel"),
      signatureHint: t("public.quote.signatureHint"),
      signaturePlaceholder: t("public.quote.signaturePlaceholder"),
      agree: quote.terms_version ? t("public.quote.agreeVersioned", { version: quote.terms_version }) : t("public.quote.agree"),
      signAndAccept: t("public.quote.signAndAccept"),
    },
  };
}
