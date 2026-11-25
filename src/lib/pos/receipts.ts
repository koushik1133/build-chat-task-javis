import { createHash } from "crypto";
import { queryOne } from "@/lib/dsql";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { formatMoney } from "@/lib/money/items";
import { PdfDocument, measureText, wrapLines, type PdfPage } from "@/lib/pdf/writer";
import { docText } from "@/lib/pdf/quote-document";
import { recipientPdfLocale } from "@/lib/pdf/locale";
import type { PdfKey } from "@/lib/i18n/pdf";
import { issueShareToken, resolveShareToken } from "@/lib/share-tokens";
import { getRegister, PosError, type RegisterDTO } from "./registers";
import { getSale, type SaleDTO } from "./sales";

/**
 * Receipts: an 80 mm roll-style PDF (226 pt wide, height fitted to the
 * content), a public link through a `receipt` share token, and email / SMS
 * delivery through the notification outbox.
 */

/** 80 mm in points. */
export const RECEIPT_WIDTH = 226.77;
const MARGIN = 10;
const SIZE = 8;
const LH = 11;

export const METHOD_LABEL: Record<string, string> = {
  cash: "Cash",
  card: "Card",
  gift_card: "Gift card",
  store_credit: "Store credit",
  voucher: "Voucher",
  loyalty: "Loyalty",
  external: "Card (terminal)",
  split: "Split",
};

export interface ReceiptLine {
  kind: "text" | "row" | "rule" | "gap";
  left?: string;
  right?: string;
  bold?: boolean;
  center?: boolean;
  size?: number;
}

/** Pure: the receipt as printable lines (used by the PDF and the plain-text email). */
export function receiptLines(
  sale: SaleDTO,
  ctx: { business: string; register: Pick<RegisterDTO, "name" | "receipt_header" | "receipt_footer"> | null; staffName?: string | null; locale?: string | null }
): ReceiptLine[] {
  // English keeps the original strings and money format byte-for-byte; other WinAnsi locales get localised labels.
  const d = docText(ctx.locale);
  const m = d.en ? (v: number) => formatMoney(v, sale.currency) : (v: number) => d.money(v, sale.currency);
  const method = (k: string) => (d.en ? METHOD_LABEL[k] : METHOD_KEYS.has(k) ? d.t(`pdf.receipt.method.${k}` as PdfKey) : undefined) ?? k;
  const out: ReceiptLine[] = [];
  out.push({ kind: "text", left: ctx.business, bold: true, center: true, size: 11 });
  if (ctx.register?.receipt_header) for (const l of ctx.register.receipt_header.split(/\r?\n/)) out.push({ kind: "text", left: l, center: true });
  out.push({ kind: "gap" });
  out.push({ kind: "row", left: d.t("pdf.receipt.number", { number: sale.number ?? "" }).trim(), right: new Date(sale.completed_at ?? sale.created_at).toISOString().slice(0, 16).replace("T", " ") });
  if (ctx.register?.name) out.push({ kind: "row", left: ctx.register.name, right: ctx.staffName ?? "" });
  if (sale.status === "voided") out.push({ kind: "text", left: d.t("pdf.receipt.voided"), bold: true, center: true });
  out.push({ kind: "rule" });
  for (const l of sale.items) {
    out.push({ kind: "row", left: l.name, right: m(l.gross_minor) });
    if (l.qty !== 1) out.push({ kind: "text", left: `  ${l.qty} x ${m(l.unit_minor)}` });
    const disc = l.line_discount_minor;
    if (disc > 0) out.push({ kind: "row", left: `  ${d.t("pdf.receipt.discount")}`, right: `-${m(disc)}` });
    if (l.note) out.push({ kind: "text", left: `  ${l.note}` });
  }
  out.push({ kind: "rule" });
  out.push({ kind: "row", left: d.t("pdf.common.subtotal"), right: m(sale.subtotal_minor) });
  const lineDisc = sale.items.reduce((s, l) => s + l.line_discount_minor, 0);
  const otherDisc = sale.discount_minor - lineDisc;
  if (otherDisc > 0) {
    const labels = [...(sale.discounts?.vouchers ?? []).map((v) => v.code), ...(sale.discounts?.points ? [d.t("pdf.receipt.points", { points: sale.discounts.points.points })] : [])];
    out.push({ kind: "row", left: labels.length > 0 ? d.t("pdf.receipt.discountWith", { labels: labels.join(", ") }) : d.t("pdf.receipt.discount"), right: `-${m(otherDisc)}` });
  }
  for (const t of sale.tax_breakdown) out.push({ kind: "row", left: `${t.name} ${d.rate(t.rate_bp)}%`, right: m(t.tax_minor) });
  if (sale.tax_breakdown.length === 0 && sale.tax_minor > 0) out.push({ kind: "row", left: d.t("pdf.common.tax"), right: m(sale.tax_minor) });
  if (sale.tip_minor > 0) out.push({ kind: "row", left: d.t("pdf.receipt.tip"), right: m(sale.tip_minor) });
  if (sale.rounding_minor !== 0) out.push({ kind: "row", left: d.t("pdf.receipt.cashRounding"), right: m(sale.rounding_minor) });
  out.push({ kind: "row", left: d.t("pdf.receipt.total"), right: m(sale.total_minor), bold: true, size: 10 });
  out.push({ kind: "gap" });
  for (const p of sale.payments) {
    out.push({ kind: "row", left: method(p.method), right: m(p.method === "cash" ? (p.tendered_minor ?? p.amount_minor) : p.amount_minor) });
  }
  if (sale.change_minor > 0) out.push({ kind: "row", left: d.t("pdf.receipt.change"), right: m(sale.change_minor) });
  if (sale.refunded_minor > 0) out.push({ kind: "row", left: d.t("pdf.receipt.refunded"), right: `-${m(sale.refunded_minor)}` });
  if ((sale.discounts?.earned_points ?? 0) > 0) out.push({ kind: "text", left: d.t("pdf.receipt.earnedPoints", { points: String(sale.discounts?.earned_points) }), center: true });
  if (ctx.register?.receipt_footer) {
    out.push({ kind: "gap" });
    for (const l of ctx.register.receipt_footer.split(/\r?\n/)) out.push({ kind: "text", left: l, center: true });
  }
  out.push({ kind: "gap" });
  out.push({ kind: "text", left: d.t("pdf.receipt.thankYou"), center: true });
  return out;
}

const METHOD_KEYS = new Set(Object.keys(METHOD_LABEL));

export function receiptText(lines: readonly ReceiptLine[]): string {
  return lines
    .map((l) => {
      if (l.kind === "rule") return "--------------------------------";
      if (l.kind === "gap") return "";
      if (l.kind === "row") return `${l.left ?? ""}  ${l.right ?? ""}`.trimEnd();
      return l.left ?? "";
    })
    .join("\n");
}

function clip(text: string, width: number, size: number, font: "Helvetica" | "Helvetica-Bold"): string {
  if (measureText(text, size, font) <= width) return text;
  let t = text;
  while (t.length > 1 && measureText(`${t}…`, size, font) > width) t = t.slice(0, -1);
  return `${t}…`;
}

/** Pure renderer: lines in, PDF bytes out. Height is fitted to the content (a roll, not a page). */
export function renderReceiptPdf(lines: readonly ReceiptLine[], title: string, opts: { locale?: string | null } = {}): Uint8Array {
  const inner = RECEIPT_WIDTH - MARGIN * 2;
  const prepared: Array<{ l: ReceiptLine; wrapped: string[] }> = lines.map((l) => ({ l, wrapped: l.kind === "text" ? wrapLines(l.left ?? "", inner, l.size ?? SIZE, l.bold ? "Helvetica-Bold" : "Helvetica") : [] }));
  const height = prepared.reduce((h, p) => h + (p.l.kind === "text" ? Math.max(1, p.wrapped.length) * LH * ((p.l.size ?? SIZE) / SIZE) : p.l.kind === "gap" ? LH / 2 : p.l.kind === "rule" ? LH / 1.5 : LH * ((p.l.size ?? SIZE) / SIZE)), MARGIN * 2 + 4);
  const doc = new PdfDocument({ width: RECEIPT_WIDTH, height: Math.max(200, Math.ceil(height)), title, subject: docText(opts.locale).t("pdf.receipt.subject") });
  const page: PdfPage = doc.addPage();
  let y = MARGIN + SIZE;
  for (const { l, wrapped } of prepared) {
    const size = l.size ?? SIZE;
    const font = l.bold ? "Helvetica-Bold" : "Helvetica";
    const step = LH * (size / SIZE);
    if (l.kind === "gap") {
      y += LH / 2;
      continue;
    }
    if (l.kind === "rule") {
      page.line(MARGIN, y - SIZE / 2, RECEIPT_WIDTH - MARGIN, y - SIZE / 2, { width: 0.5, color: [0.5, 0.5, 0.5] });
      y += LH / 1.5;
      continue;
    }
    if (l.kind === "text") {
      for (const w of wrapped.length > 0 ? wrapped : [""]) {
        page.text(l.center ? RECEIPT_WIDTH / 2 : MARGIN, y, w, { size, font, align: l.center ? "center" : "left" });
        y += step;
      }
      continue;
    }
    const right = l.right ?? "";
    const rw = measureText(right, size, font);
    page.text(MARGIN, y, clip(l.left ?? "", inner - rw - 6, size, font), { size, font });
    if (right) page.text(RECEIPT_WIDTH - MARGIN, y, right, { size, font, align: "right" });
    y += step;
  }
  return doc.render();
}

async function businessName(dataId: string): Promise<string> {
  const org = await queryOne<{ name: string }>(`SELECT name FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`, [dataId]).catch(() => null);
  return org?.name?.trim() || "Receipt";
}

async function staffName(dataId: string, id: string | null): Promise<string | null> {
  if (!id) return null;
  return (await queryOne<{ display_name: string }>(`SELECT display_name FROM staff_profiles WHERE id = $1 AND user_id = $2`, [id, dataId]).catch(() => null))?.display_name ?? null;
}

export interface BuiltReceipt {
  bytes: Uint8Array;
  filename: string;
  hash: string;
  signed: boolean;
  text: string;
}

export async function buildReceipt(dataId: string, sale: SaleDTO): Promise<BuiltReceipt> {
  const [business, register, staff, locale] = await Promise.all([businessName(dataId), getRegister(dataId, sale.register_id), staffName(dataId, sale.staff_id), recipientPdfLocale(dataId, { contactId: sale.contact_id })]);
  const lines = receiptLines(sale, { business, register, staffName: staff, locale });
  const bytes = renderReceiptPdf(lines, docText(locale).t("pdf.receipt.number", { number: sale.number ?? "" }).trim(), { locale });
  return { bytes, filename: `receipt-${sale.number ?? sale.id}.pdf`, hash: createHash("sha256").update(bytes).digest("hex"), signed: false, text: receiptText(lines) };
}

export async function receiptForSale(dataId: string, saleId: string): Promise<BuiltReceipt> {
  const sale = await getSale(dataId, saleId);
  if (!sale || sale.status === "parked") throw new PosError(404, "not_found", "Sale not found");
  return buildReceipt(dataId, sale);
}

/** Public receipt link (90 days). */
export async function issueReceiptLink(dataId: string, saleId: string, recipient?: string | null): Promise<{ url: string; token: string }> {
  const t = await issueShareToken(dataId, "receipt", saleId, 90, { recipient: recipient && recipient.includes("@") ? recipient : null });
  return { url: t.url, token: t.token };
}

export async function resolveReceiptToken(token: string): Promise<{ dataId: string; sale: SaleDTO } | null> {
  const share = await resolveShareToken("receipt", token);
  if (!share) return null;
  const sale = await getSale(share.user_id, share.entity_id);
  if (!sale || sale.status === "parked") return null;
  return { dataId: share.user_id, sale };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+?[0-9 ()-]{6,20}$/;

/** Email or text a receipt (outbox: real channel when configured, simulated otherwise). Defaults to the attached customer. */
export async function sendReceipt(dataId: string, saleId: string, input: { channel: "email" | "sms"; to?: string | null }): Promise<{ outbox_id: string; to: string; url: string }> {
  const sale = await getSale(dataId, saleId);
  if (!sale || sale.status === "parked") throw new PosError(404, "not_found", "Sale not found");
  let to = input.to?.trim() || null;
  if (!to && sale.contact_id) {
    const c = await queryOne<{ email: string | null; phone: string | null }>(`SELECT email, phone FROM crm_contacts WHERE id = $1 AND user_id = $2`, [sale.contact_id, dataId]);
    to = input.channel === "email" ? (c?.email ?? null) : (c?.phone ?? null);
  }
  if (!to) throw new PosError(400, "recipient_required", input.channel === "email" ? "Enter an email address" : "Enter a phone number");
  if (input.channel === "email" && !EMAIL_RE.test(to)) throw new PosError(400, "invalid_recipient", "That email address does not look right");
  if (input.channel === "sms" && !PHONE_RE.test(to)) throw new PosError(400, "invalid_recipient", "That phone number does not look right");
  const built = await buildReceipt(dataId, sale);
  const link = await issueReceiptLink(dataId, saleId, input.channel === "email" ? to : null);
  const business = await businessName(dataId);
  const id = await enqueueNotification(dataId, {
    channel: input.channel,
    recipient: to,
    subject: input.channel === "email" ? `Your receipt ${sale.number ?? ""} from ${business}`.replace(/\s+/g, " ") : null,
    body: input.channel === "email" ? `${built.text}\n\nView or download: ${link.url}` : `${business}: receipt ${sale.number ?? ""} for ${formatMoney(sale.total_minor, sale.currency)}. ${link.url}`,
    data: { kind: "pos_receipt", category: "orders", sale_id: saleId, number: sale.number, url: link.url },
  });
  return { outbox_id: id, to, url: link.url };
}
