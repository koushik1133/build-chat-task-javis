import { randomBytes, randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { getBranding } from "@/lib/branding";
import { businessName } from "@/lib/money/quotes";
import { appOrigin, hashToken } from "@/lib/share-tokens";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { documentHash } from "@/lib/pdf/quote-document";
import { FundError } from "./http";
import { money, sendDonorEmail } from "./notify";
import { allocateSequential, formatReceiptNumber, receiptLegalText, taxYearOf, type CounterStore, type ReceiptCountry, type ReceiptKind } from "./pure";
import { renderReceiptPdf, type ReceiptGiftLine } from "./receipt-pdf";
import { getFundSettings, type FundSettings } from "./settings";
import { DONATION_COLS, type DonationRow } from "./store";

/**
 * Tax receipts: one per gift and/or one consolidated per donor per tax year.
 *
 *  - Numbers are `<PREFIX>-<year>-<000001>` from a per-org, per-year counter (doc_counters) allocated with
 *    a compare-and-set, so concurrent issuers never share or skip a number.
 *  - `issue_key` (unique per org) makes issuing idempotent: the same gift or (donor, year, currency)
 *    never gets two live receipts, and a retried cron tick resumes where it stopped.
 *  - Void keeps the number (audit trail); re-issue voids and issues a fresh number that points back.
 *  - The wording, org and donor details are snapshotted at issue time so a later settings change never
 *    alters an issued receipt.
 */

export interface ReceiptRow {
  id: string;
  user_id: string;
  number: string;
  kind: string;
  issue_key: string;
  donation_id: string | null;
  contact_id: string | null;
  tax_year: number;
  amount_minor: string | number;
  currency: string;
  country: string;
  donor_snapshot: string;
  legal_text: string;
  gift_count: number;
  status: string;
  replaces_id: string | null;
  replaced_by_id: string | null;
  void_reason: string | null;
  token_hash: string | null;
  pdf_hash: string | null;
  emailed_at: string | Date | null;
  issued_at: string | Date;
  voided_at: string | Date | null;
  created_at: string | Date;
}
const COLS =
  "id, user_id, number, kind, issue_key, donation_id, contact_id, tax_year, amount_minor, currency, country, donor_snapshot, legal_text, gift_count, status, replaces_id, replaced_by_id, void_reason, token_hash, pdf_hash, emailed_at, issued_at, voided_at, created_at";

interface DonorSnapshot {
  name: string;
  email: string | null;
  address: string | null;
  tax_id: string | null;
  org: { name: string; address: string | null; registration_number: string | null; tax_id: string | null; signatory: string | null };
  gifts: ReceiptGiftLine[];
}

export interface ReceiptDTO {
  id: string;
  number: string;
  kind: ReceiptKind;
  donation_id: string | null;
  contact_id: string | null;
  donor_name: string;
  donor_email: string | null;
  tax_year: number;
  amount_minor: number;
  currency: string;
  country: string;
  gift_count: number;
  status: "issued" | "void";
  replaces_id: string | null;
  replaced_by_id: string | null;
  void_reason: string | null;
  emailed_at: string | null;
  issued_at: string;
  voided_at: string | null;
  created_at: string;
}

const iso = (v: string | Date | null): string | null => (v ? new Date(v).toISOString() : null);

function snapshotOf(r: ReceiptRow): DonorSnapshot {
  try {
    return JSON.parse(r.donor_snapshot) as DonorSnapshot;
  } catch {
    return { name: "Donor", email: null, address: null, tax_id: null, org: { name: "", address: null, registration_number: null, tax_id: null, signatory: null }, gifts: [] };
  }
}

export function toReceiptDTO(r: ReceiptRow): ReceiptDTO {
  const s = snapshotOf(r);
  return {
    id: r.id,
    number: r.number,
    kind: r.kind === "annual" ? "annual" : "single",
    donation_id: r.donation_id,
    contact_id: r.contact_id,
    donor_name: s.name,
    donor_email: s.email,
    tax_year: Number(r.tax_year),
    amount_minor: Number(r.amount_minor),
    currency: r.currency,
    country: r.country,
    gift_count: Number(r.gift_count),
    status: r.status === "void" ? "void" : "issued",
    replaces_id: r.replaces_id,
    replaced_by_id: r.replaced_by_id,
    void_reason: r.void_reason,
    emailed_at: iso(r.emailed_at),
    issued_at: iso(r.issued_at) ?? "",
    voided_at: iso(r.voided_at),
    created_at: iso(r.created_at) ?? "",
  };
}

/* ─── Numbering ──────────────────────────────────────────────────────── */

/** doc_counters-backed store for `allocateSequential` (conditional UPDATE = compare-and-set). */
export function docCounterStore(dataId: string): CounterStore {
  return {
    async read(key) {
      const r = await queryOne<{ next_value: number | string }>(`SELECT next_value FROM doc_counters WHERE user_id = $1 AND kind = $2`, [dataId, key]);
      return r ? Number(r.next_value) : null;
    },
    async insertFirst(key, next) {
      const r = await query(`INSERT INTO doc_counters (user_id, kind, next_value) VALUES ($1, $2, $3) ON CONFLICT (user_id, kind) DO NOTHING RETURNING user_id`, [dataId, key, next]);
      return r.length > 0;
    },
    async cas(key, expected, next) {
      const r = await query(`UPDATE doc_counters SET next_value = $3 WHERE user_id = $1 AND kind = $2 AND next_value = $4 RETURNING user_id`, [dataId, key, next, expected]);
      return r.length > 0;
    },
  };
}

export async function nextReceiptNumber(dataId: string, year: number, prefix: string): Promise<string> {
  const n = await allocateSequential(docCounterStore(dataId), `fund_receipt:${year}`);
  return formatReceiptNumber(prefix, year, n);
}

/* ─── Issue ──────────────────────────────────────────────────────────── */

async function orgSnapshot(dataId: string, s: FundSettings): Promise<DonorSnapshot["org"]> {
  const name = s.legal_name?.trim() || (await businessName(dataId));
  return { name, address: s.address, registration_number: s.registration_number, tax_id: s.tax_id, signatory: s.signatory_name };
}

function legalFor(s: FundSettings, orgName: string): string {
  return receiptLegalText({ country: s.receipt_country, legal_name: orgName, registration_number: s.registration_number, tax_id: s.tax_id, registration_valid_until: s.registration_valid_until, hmrc_charity_ref: s.hmrc_charity_ref, legal_text: s.legal_text });
}

function donorAddress(d: Pick<DonationRow, "gift_aid_house" | "gift_aid_address" | "gift_aid_postcode">): string | null {
  const parts = [[d.gift_aid_house, d.gift_aid_address].filter(Boolean).join(" "), d.gift_aid_postcode].filter((x) => x && x.trim());
  return parts.length ? parts.join("\n") : null;
}

interface IssueInput {
  kind: ReceiptKind;
  issueKey: string;
  donationId: string | null;
  contactId: string | null;
  taxYear: number;
  amountMinor: number;
  currency: string;
  donor: Omit<DonorSnapshot, "org" | "gifts">;
  gifts: ReceiptGiftLine[];
  replacesId?: string | null;
  settings: FundSettings;
}

/** Insert a receipt unless its issue_key already exists (returns the existing one, `created: false`). */
const PENDING = "pending:";

/** Give a claimed row its real number (also repairs a row left numberless by a crash). */
async function assignNumber(dataId: string, row: ReceiptRow, prefix: string, owner = false): Promise<ReceiptRow> {
  if (!row.number.startsWith(PENDING)) return row;
  // Only the creator numbers a fresh row; others repair it only once it is clearly abandoned (crash).
  if (!owner && Date.now() - new Date(row.created_at).getTime() < 60_000) return row;
  const number = await nextReceiptNumber(dataId, Number(row.tax_year), prefix);
  const done = await queryOne<ReceiptRow>(`UPDATE fund_receipts SET number = $3 WHERE id = $1 AND user_id = $2 AND number = $4 RETURNING ${COLS}`, [row.id, dataId, number, row.number]);
  return done ?? ((await getReceiptRow(dataId, row.id)) as ReceiptRow);
}

/**
 * Insert a receipt unless its issue_key already exists (returns the existing one, `created: false`).
 * The row is claimed first (placeholder number) and numbered only after winning the issue_key, so a lost
 * race never consumes a number: the sequence stays gap-free and duplicate-free.
 */
async function insertReceipt(dataId: string, i: IssueInput): Promise<{ receipt: ReceiptRow; token: string | null; created: boolean }> {
  const existing = await queryOne<ReceiptRow>(`SELECT ${COLS} FROM fund_receipts WHERE user_id = $1 AND issue_key = $2`, [dataId, i.issueKey]);
  if (existing) return { receipt: await assignNumber(dataId, existing, i.settings.receipt_prefix), token: null, created: false };
  const org = await orgSnapshot(dataId, i.settings);
  const id = randomUUID();
  const token = randomBytes(24).toString("base64url");
  const snapshot: DonorSnapshot = { ...i.donor, org, gifts: i.gifts.slice(0, 400) };
  const row = await queryOne<ReceiptRow>(
    `INSERT INTO fund_receipts (id, user_id, number, kind, issue_key, donation_id, contact_id, tax_year, amount_minor, currency, country, donor_snapshot, legal_text, gift_count, status, replaces_id, token_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'issued', $15, $16)
     ON CONFLICT (user_id, issue_key) DO NOTHING RETURNING ${COLS}`,
    [id, dataId, `${PENDING}${id}`, i.kind, i.issueKey, i.donationId, i.contactId, i.taxYear, i.amountMinor, i.currency, i.settings.receipt_country, JSON.stringify(snapshot), legalFor(i.settings, org.name), i.gifts.length, i.replacesId ?? null, hashToken(token)]
  );
  if (row) return { receipt: await assignNumber(dataId, row, i.settings.receipt_prefix, true), token, created: true };
  const winner = await queryOne<ReceiptRow>(`SELECT ${COLS} FROM fund_receipts WHERE user_id = $1 AND issue_key = $2`, [dataId, i.issueKey]);
  if (!winner) throw new Error("receipt insert lost and no existing row");
  return { receipt: await assignNumber(dataId, winner, i.settings.receipt_prefix), token: null, created: false };
}

export function receiptUrl(token: string): string {
  return `${appOrigin()}/api/give/receipt/${token}`;
}

function giftLine(d: DonationRow, campaignTitle: string | null): ReceiptGiftLine {
  const what = [campaignTitle ?? "Donation", d.recurring_gift_id ? "(recurring)" : null, d.method !== "card" && d.method !== "simulated" ? `- ${d.method.replace("_", " ")}` : null].filter(Boolean).join(" ");
  return { date: new Date(d.received_at ?? d.created_at).toISOString(), description: what, amount_minor: Number(d.total_minor) };
}

/** Receipt for one succeeded gift (idempotent per donation). Returns the public URL when newly issued. */
export async function issueGiftReceipt(dataId: string, donation: DonationRow, campaignTitle: string | null, settings?: FundSettings): Promise<{ receipt: ReceiptDTO; url: string | null; created: boolean }> {
  if (donation.status !== "succeeded") throw new FundError("not_receiptable", "Only completed gifts get a receipt", 409);
  const s = settings ?? (await getFundSettings(dataId));
  const when = new Date(donation.received_at ?? donation.created_at);
  const out = await insertReceipt(dataId, {
    kind: "single",
    issueKey: `gift:${donation.id}`,
    donationId: donation.id,
    contactId: donation.contact_id,
    taxYear: taxYearOf(when, s.receipt_country),
    amountMinor: Number(donation.total_minor),
    currency: donation.currency,
    donor: { name: donation.donor_name ?? "Donor", email: donation.donor_email, address: donorAddress(donation), tax_id: donation.donor_tax_id },
    gifts: [giftLine(donation, campaignTitle)],
    settings: s,
  });
  return { receipt: toReceiptDTO(out.receipt), url: out.token ? receiptUrl(out.token) : null, created: out.created };
}

/** Year bounds in UTC for a tax year label. */
export function taxYearBounds(year: number, country: ReceiptCountry): { start: Date; end: Date } {
  if (country === "IN") return { start: new Date(Date.UTC(year, 3, 1)), end: new Date(Date.UTC(year + 1, 3, 1)) };
  return { start: new Date(Date.UTC(year, 0, 1)), end: new Date(Date.UTC(year + 1, 0, 1)) };
}

/** Every gift an annual receipt covers (still succeeded: refunded gifts drop out). */
async function annualGifts(dataId: string, contactId: string, currency: string, year: number, country: ReceiptCountry): Promise<Array<DonationRow & { campaign_title: string | null }>> {
  const { start, end } = taxYearBounds(year, country);
  return query<DonationRow & { campaign_title: string | null }>(
    `SELECT ${DONATION_COLS.split(", ").map((c) => `d.${c}`).join(", ")}, c.title AS campaign_title FROM fund_donations d LEFT JOIN fund_campaigns c ON c.id = d.campaign_id AND c.user_id = d.user_id
      WHERE d.user_id = $1 AND d.contact_id = $2 AND d.currency = $3 AND d.status = 'succeeded' AND d.received_at >= $4 AND d.received_at < $5 ORDER BY d.received_at ASC, d.id ASC LIMIT 5000`,
    [dataId, contactId, currency, start.toISOString(), end.toISOString()]
  );
}

/** Consolidated receipt per (donor, currency) for a tax year. Idempotent; bounded per call. */
export async function issueAnnualReceipts(dataId: string, year: number, opts: { limit?: number; email?: boolean } = {}): Promise<{ issued: number; existing: number }> {
  const s = await getFundSettings(dataId);
  const { start, end } = taxYearBounds(year, s.receipt_country);
  const groups = await query<{ contact_id: string; currency: string; total: string; n: string }>(
    `SELECT d.contact_id, d.currency, SUM(d.total_minor) AS total, COUNT(*) AS n FROM fund_donations d
      WHERE d.user_id = $1 AND d.status = 'succeeded' AND d.contact_id IS NOT NULL AND d.received_at >= $2 AND d.received_at < $3
        AND NOT EXISTS (SELECT 1 FROM fund_receipts r WHERE r.user_id = d.user_id AND r.issue_key = 'annual:' || d.contact_id || ':' || $5::text || ':' || d.currency)
      GROUP BY d.contact_id, d.currency ORDER BY d.contact_id ASC, d.currency ASC LIMIT $4`,
    [dataId, start.toISOString(), end.toISOString(), Math.min(Math.max(opts.limit ?? 200, 1), 1000), String(year)]
  );
  let issued = 0;
  // Donors already receipted are filtered out in SQL, so the per-call limit always reaches new ones.
  let existing = Number((await queryOne<{ n: string }>(`SELECT COUNT(*) AS n FROM fund_receipts WHERE user_id = $1 AND kind = 'annual' AND tax_year = $2 AND issue_key LIKE 'annual:%'`, [dataId, year]))?.n ?? 0);
  for (const g of groups) {
    const key = `annual:${g.contact_id}:${year}:${g.currency}`;
    const gifts = await annualGifts(dataId, g.contact_id, g.currency, year, s.receipt_country);
    if (gifts.length === 0) continue;
    const last = gifts[gifts.length - 1];
    const out = await insertReceipt(dataId, {
      kind: "annual",
      issueKey: key,
      donationId: null,
      contactId: g.contact_id,
      taxYear: year,
      amountMinor: gifts.reduce((a, d) => a + Number(d.total_minor), 0),
      currency: g.currency,
      donor: { name: last.donor_name ?? "Donor", email: last.donor_email, address: donorAddress(last), tax_id: gifts.map((d) => d.donor_tax_id).find(Boolean) ?? null },
      gifts: gifts.map((d) => giftLine(d, d.campaign_title)),
      settings: s,
    });
    if (out.created) {
      issued++;
      if (opts.email !== false && out.token) await emailReceipt(dataId, out.receipt, receiptUrl(out.token), "annual");
    } else existing++;
  }
  return { issued, existing };
}

export async function emailReceipt(dataId: string, r: ReceiptRow, url: string, why: "annual" | "reissue" | "resend"): Promise<boolean> {
  const snap = snapshotOf(r);
  if (!snap.email) return false;
  const subject = why === "annual" ? `Your ${r.tax_year} giving summary from {{org}}` : why === "reissue" ? "Your corrected donation receipt from {{org}}" : "Your donation receipt from {{org}}";
  const body =
    `Dear {{donor_name}},\n\n` +
    (why === "annual" ? `Thank you for your support in ${r.tax_year}. Your consolidated receipt for {{amount}} is ready.` : why === "reissue" ? "We have issued a corrected receipt for your gift. Please use it in place of the earlier one." : "Here is your donation receipt.") +
    `\n\nReceipt ${r.number}: {{receipt_url}}\n\nWith thanks,\n{{org}}`;
  const id = await sendDonorEmail(dataId, snap.email, { subject, body }, { donor_name: snap.name, amount: money(Number(r.amount_minor), r.currency), receipt_url: url }, { kind: `fundraising_receipt_${why}`, receipt_id: r.id });
  if (id) await query(`UPDATE fund_receipts SET emailed_at = NOW() WHERE id = $1 AND user_id = $2`, [r.id, dataId]);
  return Boolean(id);
}

export async function markReceiptEmailed(dataId: string, receiptId: string): Promise<void> {
  await query(`UPDATE fund_receipts SET emailed_at = NOW() WHERE id = $1 AND user_id = $2`, [receiptId, dataId]);
}

/* ─── Void / re-issue ────────────────────────────────────────────────── */

export async function getReceiptRow(dataId: string, id: string): Promise<ReceiptRow | null> {
  return queryOne<ReceiptRow>(`SELECT ${COLS} FROM fund_receipts WHERE id = $1 AND user_id = $2`, [id, dataId]);
}

export async function voidReceipt(dataId: string, id: string, reason: string): Promise<ReceiptDTO> {
  const r = await queryOne<ReceiptRow>(
    `UPDATE fund_receipts SET status = 'void', voided_at = NOW(), void_reason = $3 WHERE id = $1 AND user_id = $2 AND status = 'issued' RETURNING ${COLS}`,
    [id, dataId, reason.slice(0, 300)]
  );
  if (r) return toReceiptDTO(r);
  const cur = await getReceiptRow(dataId, id);
  if (!cur) throw new FundError("not_found", "Receipt not found", 404);
  throw new FundError("already_void", "This receipt is already void", 409);
}

/** Void the receipt and issue a corrected copy (new number, fresh snapshot of the gift and settings). */
export async function reissueReceipt(dataId: string, id: string, reason: string): Promise<{ receipt: ReceiptDTO; url: string | null }> {
  const old = await getReceiptRow(dataId, id);
  if (!old) throw new FundError("not_found", "Receipt not found", 404);
  if (old.replaced_by_id) throw new FundError("already_reissued", "This receipt was already re-issued", 409);
  if (old.status === "issued") await voidReceipt(dataId, id, reason || "Re-issued");
  const s = await getFundSettings(dataId);
  const snap = snapshotOf(old);
  let gifts = snap.gifts;
  let amount = Number(old.amount_minor);
  let donor: Omit<DonorSnapshot, "org" | "gifts"> = { name: snap.name, email: snap.email, address: snap.address, tax_id: snap.tax_id };
  if (old.donation_id) {
    const d = await queryOne<DonationRow & { campaign_title: string | null }>(
      `SELECT ${DONATION_COLS.split(", ").map((c) => `d.${c}`).join(", ")}, c.title AS campaign_title FROM fund_donations d LEFT JOIN fund_campaigns c ON c.id = d.campaign_id AND c.user_id = d.user_id WHERE d.id = $1 AND d.user_id = $2`,
      [old.donation_id, dataId]
    );
    if (!d || d.status !== "succeeded") throw new FundError("not_receiptable", "The gift is no longer complete (refunded?) so it cannot be re-issued", 409);
    gifts = [giftLine(d, d.campaign_title)];
    amount = Number(d.total_minor);
    donor = { name: d.donor_name ?? snap.name, email: d.donor_email ?? snap.email, address: donorAddress(d) ?? snap.address, tax_id: d.donor_tax_id ?? snap.tax_id };
  } else if (old.kind === "annual" && old.contact_id) {
    // The corrected annual receipt covers the gifts that still stand, not the ones refunded since.
    const rows = await annualGifts(dataId, old.contact_id, old.currency, Number(old.tax_year), old.country as ReceiptCountry);
    if (rows.length === 0) throw new FundError("not_receiptable", "No completed gifts are left for that year, so it cannot be re-issued", 409);
    gifts = rows.map((d) => giftLine(d, d.campaign_title));
    amount = rows.reduce((a, d) => a + Number(d.total_minor), 0);
  }
  const out = await insertReceipt(dataId, {
    kind: old.kind === "annual" ? "annual" : "single",
    issueKey: `reissue:${old.id}`,
    donationId: old.donation_id,
    contactId: old.contact_id,
    taxYear: Number(old.tax_year),
    amountMinor: amount,
    currency: old.currency,
    donor,
    gifts,
    replacesId: old.id,
    settings: s,
  });
  await query(`UPDATE fund_receipts SET replaced_by_id = $3 WHERE id = $1 AND user_id = $2 AND replaced_by_id IS NULL`, [old.id, dataId, out.receipt.id]);
  const url = out.token ? receiptUrl(out.token) : null;
  if (out.created && url) await emailReceipt(dataId, out.receipt, url, "reissue");
  return { receipt: toReceiptDTO(out.receipt), url };
}

/** Void the live per-gift receipt of a refunded gift. */
export async function voidReceiptsForDonation(dataId: string, donationId: string, reason: string): Promise<number> {
  const rows = await query<{ id: string }>(`UPDATE fund_receipts SET status = 'void', voided_at = NOW(), void_reason = $3 WHERE user_id = $1 AND donation_id = $2 AND status = 'issued' RETURNING id`, [dataId, donationId, reason]);
  return rows.length;
}

/* ─── Lists, PDF ─────────────────────────────────────────────────────── */

export async function listReceipts(dataId: string, opts: { kind?: ReceiptKind | null; status?: "issued" | "void" | null; year?: number | null; contactId?: string | null; donationId?: string | null; cursor?: Cursor | null; limit?: number } = {}): Promise<ReceiptDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM fund_receipts WHERE user_id = $1`;
  const eq = (col: string, v: unknown) => {
    if (v === null || v === undefined) return;
    params.push(v);
    sql += ` AND ${col} = $${params.length}`;
  };
  eq("kind", opts.kind);
  eq("status", opts.status);
  eq("tax_year", opts.year);
  eq("contact_id", opts.contactId);
  eq("donation_id", opts.donationId);
  sql += keysetClause(opts.cursor, params);
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 201));
  sql += ` ORDER BY ${keysetOrder()} LIMIT $${params.length}`;
  return (await query<ReceiptRow>(sql, params)).map(toReceiptDTO);
}

export async function buildReceiptPdf(dataId: string, r: ReceiptRow): Promise<{ bytes: Uint8Array; filename: string; hash: string }> {
  const snap = snapshotOf(r);
  const branding = await getBranding(dataId).catch(() => null);
  const replaces = r.replaces_id ? await queryOne<{ number: string }>(`SELECT number FROM fund_receipts WHERE id = $1 AND user_id = $2`, [r.replaces_id, dataId]) : null;
  const bytes = renderReceiptPdf({
    number: r.number,
    kind: r.kind === "annual" ? "annual" : "single",
    status: r.status,
    tax_year: Number(r.tax_year),
    currency: r.currency,
    amount_minor: Number(r.amount_minor),
    issued_at: new Date(r.issued_at).toISOString(),
    country: r.country,
    legal_text: r.legal_text,
    org: { ...snap.org, support_email: branding?.support_email ?? null, primary_color: branding?.primary_color ?? null },
    donor: { name: snap.name, email: snap.email, address: snap.address, tax_id: snap.tax_id },
    gifts: snap.gifts,
    replaces_number: replaces?.number ?? null,
    void_reason: r.status === "void" ? r.void_reason ?? "voided" : null,
  });
  const hash = documentHash(bytes);
  if (!r.pdf_hash && r.status === "issued") await query(`UPDATE fund_receipts SET pdf_hash = $3 WHERE id = $1 AND user_id = $2 AND pdf_hash IS NULL`, [r.id, dataId, hash]).catch(() => undefined);
  return { bytes, filename: `Receipt-${r.number}.pdf`, hash };
}

/** Public download by token (only the hash is stored). */
export async function receiptByToken(token: string): Promise<ReceiptRow | null> {
  if (!token || token.length > 100 || !/^[A-Za-z0-9_-]+$/.test(token)) return null;
  return queryOne<ReceiptRow>(`SELECT ${COLS} FROM fund_receipts WHERE token_hash = $1`, [hashToken(token)]);
}

/** Staff "resend": rotates the link (old tokens stop working) and emails the donor. */
export async function resendReceipt(dataId: string, id: string): Promise<{ sent: boolean; url: string }> {
  const token = randomBytes(24).toString("base64url");
  const r = await queryOne<ReceiptRow>(`UPDATE fund_receipts SET token_hash = $3 WHERE id = $1 AND user_id = $2 RETURNING ${COLS}`, [id, dataId, hashToken(token)]);
  if (!r) throw new FundError("not_found", "Receipt not found", 404);
  const url = receiptUrl(token);
  return { sent: await emailReceipt(dataId, r, url, "resend"), url };
}
