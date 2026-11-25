import { PdfDocument } from "./writer";
import {
  Flow,
  INK,
  MUTED,
  PANEL,
  RULE,
  customerLines,
  docText,
  drawFooters,
  drawHeader,
  drawItemsTable,
  drawParty,
  drawSection,
  drawTotals,
  fitSize,
  fmtDateOnly,
  fmtMinor,
  issuerLines,
  taxRows,
  type DocText,
  type DocBranding,
  type DocLineItem,
  type DocParties,
  type DocTaxRow,
  type RenderOptions,
} from "./quote-document";

/** Credit note and customer statement PDFs (pure renderers, same look as quotes/invoices). */

export interface CreditNoteDocInput {
  number: string;
  status: string;
  currency: string;
  items: DocLineItem[];
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  tax_breakdown?: DocTaxRow[];
  reason: string | null;
  invoice_number: string | null;
  contact_name: string | null;
  contact_email?: string | null;
  created_at: string;
  issued_at: string | null;
  parties?: DocParties;
}

function hexColor(c: string | null | undefined): readonly [number, number, number] | null {
  if (!c || !/^#[0-9a-f]{6}$/i.test(c)) return null;
  return [parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255];
}

export function renderCreditNotePdf(note: CreditNoteDocInput, branding: DocBranding, opts: RenderOptions = {}): Uint8Array {
  const d = docText(opts.locale);
  const brand = branding.brand_name?.trim() || opts.business?.trim() || d.t("pdf.creditNote.name");
  const accent = hexColor(branding.primary_color) ?? [0.97, 0.45, 0.09];
  const docTitle = d.t("pdf.creditNote.docTitle", { number: note.number });
  const doc = new PdfDocument({ title: docTitle, author: brand, subject: docTitle });
  const meta: Array<[string, string]> = [
    [d.t("pdf.common.date"), d.date(note.issued_at ?? note.created_at)],
    [d.t("pdf.common.status"), d.status(note.status)],
  ];
  if (note.invoice_number) meta.push([d.t("pdf.creditNote.againstInvoice"), note.invoice_number]);
  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: d.t("pdf.creditNote.title"), number: note.number, accent, meta, text: d }, 48));
  if (issuerLines(note.parties, d).length) drawParty(flow, d.t("pdf.common.from"), [brand, ...issuerLines(note.parties, d)]);
  drawParty(flow, d.t("pdf.creditNote.creditedTo"), customerLines(note.contact_name, note.contact_email, note.parties, d));
  drawItemsTable(flow, note.items, note.currency, note.parties?.rate_labels, d);
  flow.gap(6);
  drawTotals(
    flow,
    [
      [d.t("pdf.common.subtotal"), d.money(note.subtotal_minor, note.currency)],
      ...taxRows(note.tax_minor, note.currency, note.tax_breakdown, d),
      [d.t("pdf.creditNote.totalCredit"), d.money(note.total_minor, note.currency), true],
    ],
    d
  );
  if (note.reason) drawSection(flow, d.t("pdf.creditNote.reason"), note.reason);
  drawFooters(doc, [brand, branding.support_email ?? null, docTitle].filter(Boolean).join("  ·  "), 48, d);
  return doc.render();
}

export interface StatementDocInput {
  contact: { name: string; email: string | null; company: string | null; tax_number: string | null; billing_address: string | null };
  from: string;
  to: string;
  entries: Array<{ date: string; kind: string; ref: string; description: string; currency: string; amount_minor: number; running_minor: number }>;
  balances: Array<{ currency: string; opening_minor: number; invoiced_minor: number; paid_minor: number; credited_minor: number; refunded_minor: number; closing_minor: number }>;
  generated_at: string;
  parties?: DocParties;
}

/** Statement lines are generated in English by the ledger; re-word the known shapes for other locales. */
function statementDescription(e: StatementDocInput["entries"][number], d: DocText): string {
  if (d.en) return e.description;
  const ref = e.ref;
  if (e.kind === "invoice" && e.description === `Invoice ${ref}`) return d.t("pdf.statement.entry.invoice", { ref });
  if (e.kind === "credit_note" && e.description === `Credit note ${ref}`) return d.t("pdf.statement.entry.creditNote", { ref });
  if (e.kind === "refund" && e.description === `Refund on ${ref}`) return d.t("pdf.statement.entry.refund", { ref });
  if (e.kind === "payment") {
    const m = /^Payment \((.*)\) on (.*)$/.exec(e.description);
    if (m && m[2] === ref) return d.t("pdf.statement.entry.payment", { provider: m[1], ref });
  }
  return e.description;
}

export function renderStatementPdf(st: StatementDocInput, branding: DocBranding, opts: RenderOptions = {}): Uint8Array {
  const d = docText(opts.locale);
  const brand = branding.brand_name?.trim() || opts.business?.trim() || d.t("pdf.statement.name");
  const accent = hexColor(branding.primary_color) ?? [0.97, 0.45, 0.09];
  const subject = d.t("pdf.statement.subject");
  const doc = new PdfDocument({ title: d.t("pdf.statement.docTitle", { name: st.contact.name }), author: brand, subject });
  const meta: Array<[string, string]> = [
    [d.t("pdf.statement.period"), d.t("pdf.statement.periodRange", { from: d.date(st.from), to: d.date(st.to) })],
    [d.t("pdf.statement.generated"), d.date(st.generated_at)],
  ];
  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: d.t("pdf.statement.title"), number: st.contact.name, accent, meta, text: d }, 48));
  if (issuerLines(st.parties, d).length) drawParty(flow, d.t("pdf.common.from"), [brand, ...issuerLines(st.parties, d)]);
  drawParty(flow, d.t("pdf.statement.customer"), customerLines(st.contact.name, st.contact.email, { contact_tax_number: st.contact.tax_number, contact_billing_address: st.contact.billing_address }, d).concat(st.contact.company ? [st.contact.company] : []));

  for (const b of st.balances) {
    const rows = st.entries.filter((e) => e.currency === b.currency);
    flow.ensure(40);
    flow.page.text(flow.margin, flow.y, d.t("pdf.statement.account", { currency: b.currency }), { size: 8, font: "Helvetica-Bold", color: MUTED });
    flow.y += 14;

    const x0 = flow.margin;
    const xBal = flow.right;
    const xAmt = xBal - 100;
    const xRef = x0 + 70;
    const xDesc = xRef + 90;
    const head = (text: string, width: number) => (d.en ? 8 : fitSize(text, width, 8, "Helvetica-Bold"));
    const header = () => {
      flow.ensure(24);
      flow.page.rect(x0, flow.y - 11, flow.width, 18, { fill: PANEL });
      const cDate = d.t("pdf.statement.colDate");
      const cRef = d.t("pdf.statement.colRef");
      const cDesc = d.t("pdf.common.colDescription");
      const cAmt = d.t("pdf.common.colAmount");
      const cBal = d.t("pdf.statement.colBalance");
      flow.page.text(x0 + 6, flow.y + 1, cDate, { size: head(cDate, xRef - x0 - 10), font: "Helvetica-Bold", color: MUTED });
      flow.page.text(xRef, flow.y + 1, cRef, { size: head(cRef, xDesc - xRef - 4), font: "Helvetica-Bold", color: MUTED });
      flow.page.text(xDesc, flow.y + 1, cDesc, { size: head(cDesc, xAmt - xDesc - 110), font: "Helvetica-Bold", color: MUTED });
      flow.page.text(xAmt, flow.y + 1, cAmt, { size: head(cAmt, 92), font: "Helvetica-Bold", color: MUTED, align: "right" });
      flow.page.text(xBal, flow.y + 1, cBal, { size: head(cBal, 92), font: "Helvetica-Bold", color: MUTED, align: "right" });
      flow.y += 18;
    };
    header();
    const line = (date: string, ref: string, desc: string, amount: string, bal: string, bold = false) => {
      const before = flow.y;
      flow.ensure(18);
      if (flow.y !== before) header();
      const font = bold ? "Helvetica-Bold" : "Helvetica";
      flow.page.text(x0 + 6, flow.y + 4, date, { size: 9, color: INK, font });
      flow.page.text(xRef, flow.y + 4, ref, { size: 9, color: INK, font });
      flow.page.textBlock(xDesc, flow.y + 4, desc, { size: 9, color: INK, font, maxWidth: xAmt - xDesc - 110, lineHeight: 11 });
      flow.page.text(xAmt, flow.y + 4, amount, { size: 9, color: INK, align: "right", font });
      flow.page.text(xBal, flow.y + 4, bal, { size: 9, color: INK, align: "right", font });
      flow.y += 17;
      flow.page.line(x0, flow.y - 4, flow.right, flow.y - 4, { color: RULE });
    };
    line(d.shortDate(st.from), "", d.t("pdf.statement.openingBalance"), "", d.money(b.opening_minor, b.currency), true);
    for (const e of rows) line(d.shortDate(e.date), e.ref, statementDescription(e, d), d.money(e.amount_minor, b.currency), d.money(e.running_minor, b.currency));
    line(d.shortDate(st.to), "", d.t("pdf.statement.closingBalance"), "", d.money(b.closing_minor, b.currency), true);
    flow.gap(8);
    drawTotals(
      flow,
      [
        [d.t("pdf.statement.invoiced"), d.money(b.invoiced_minor, b.currency)],
        [d.t("pdf.common.paid"), d.money(-b.paid_minor, b.currency)],
        [d.t("pdf.statement.credited"), d.money(-b.credited_minor, b.currency)],
        ...(b.refunded_minor > 0 ? ([[d.t("pdf.statement.refunded"), d.money(b.refunded_minor, b.currency)]] as Array<[string, string, boolean?]>) : []),
        [b.closing_minor > 0 ? d.t("pdf.statement.amountDue") : d.t("pdf.statement.balance"), d.money(b.closing_minor, b.currency), true],
      ],
      d
    );
  }
  if (st.balances.length === 0) {
    flow.ensure(20);
    flow.page.text(flow.margin, flow.y, d.t("pdf.statement.empty"), { size: 10, color: MUTED });
    flow.gap(20);
  }
  drawFooters(doc, [brand, branding.support_email ?? null, subject].filter(Boolean).join("  ·  "), 48, d);
  return doc.render();
}

/* ─── Procurement: purchase orders and supplier bills ─────────────────────── */

export interface PurchaseOrderDocInput {
  number: string;
  status: string;
  currency: string;
  items: DocLineItem[];
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  expected_at: string | null;
  notes: string | null;
  supplier_name: string | null;
  supplier_email?: string | null;
  created_at: string;
  sent_at?: string | null;
  /** Supplier address / tax number ride in `contact_*`; issuer tax id as usual. */
  parties?: DocParties;
}

/** Purchase order: our business orders from the supplier (unit = unit cost). */
export function renderPurchaseOrderPdf(po: PurchaseOrderDocInput, branding: DocBranding, opts: RenderOptions = {}): Uint8Array {
  const d = docText(opts.locale);
  const brand = branding.brand_name?.trim() || opts.business?.trim() || d.t("pdf.purchaseOrder.name");
  const accent = hexColor(branding.primary_color) ?? [0.97, 0.45, 0.09];
  const docTitle = d.t("pdf.purchaseOrder.docTitle", { number: po.number });
  const doc = new PdfDocument({ title: docTitle, author: brand, subject: docTitle });
  const meta: Array<[string, string]> = [
    [d.t("pdf.common.date"), d.date(po.sent_at ?? po.created_at)],
    [d.t("pdf.common.status"), d.status(po.status)],
  ];
  if (po.expected_at) meta.push([d.t("pdf.purchaseOrder.expectedBy"), d.date(po.expected_at)]);
  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: d.t("pdf.purchaseOrder.title"), number: po.number, accent, meta, text: d }, 48));
  drawParty(flow, d.t("pdf.purchaseOrder.orderedBy"), [brand, ...issuerLines(po.parties, d)]);
  drawParty(flow, d.t("pdf.common.supplier"), customerLines(po.supplier_name, po.supplier_email, po.parties, d));
  drawItemsTable(flow, po.items, po.currency, po.parties?.rate_labels, d);
  flow.gap(6);
  drawTotals(
    flow,
    [
      [d.t("pdf.common.subtotal"), d.money(po.subtotal_minor, po.currency)],
      ...taxRows(po.tax_minor, po.currency, undefined, d),
      [d.t("pdf.purchaseOrder.orderTotal"), d.money(po.total_minor, po.currency), true],
    ],
    d
  );
  if (po.notes) drawSection(flow, d.t("pdf.common.notes"), po.notes);
  drawFooters(doc, [brand, branding.support_email ?? null, docTitle].filter(Boolean).join("  ·  "), 48, d);
  return doc.render();
}

export interface SupplierBillDocInput {
  number: string;
  supplier_ref: string | null;
  po_number: string | null;
  status: string;
  currency: string;
  items: DocLineItem[];
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  paid_minor: number;
  issued_at: string | null;
  due_at: string | null;
  notes: string | null;
  supplier_name: string | null;
  created_at: string;
  parties?: DocParties;
}

/** Supplier bill (accounts payable): what we owe a supplier, for the internal record. */
export function renderSupplierBillPdf(bill: SupplierBillDocInput, branding: DocBranding, opts: RenderOptions = {}): Uint8Array {
  const brand = branding.brand_name?.trim() || opts.business?.trim() || "Supplier bill";
  const accent = hexColor(branding.primary_color) ?? [0.97, 0.45, 0.09];
  const doc = new PdfDocument({ title: `Supplier bill ${bill.number}`, author: brand, subject: `Supplier bill ${bill.number}` });
  const meta: Array<[string, string]> = [
    ["Issued", fmtDateOnly(bill.issued_at ?? bill.created_at)],
    ["Due", fmtDateOnly(bill.due_at)],
    ["Status", bill.status.replace(/_/g, " ")],
  ];
  if (bill.supplier_ref) meta.push(["Supplier ref", bill.supplier_ref]);
  if (bill.po_number) meta.push(["Purchase order", bill.po_number]);
  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: "SUPPLIER BILL", number: bill.number, accent, meta }, 48));
  drawParty(flow, "Billed to", [brand, ...issuerLines(bill.parties)]);
  drawParty(flow, "Supplier", customerLines(bill.supplier_name, null, bill.parties));
  drawItemsTable(flow, bill.items, bill.currency, bill.parties?.rate_labels);
  flow.gap(6);
  const outstanding = Math.max(bill.total_minor - bill.paid_minor, 0);
  drawTotals(flow, [
    ["Subtotal", fmtMinor(bill.subtotal_minor, bill.currency)],
    ...taxRows(bill.tax_minor, bill.currency),
    ["Total", fmtMinor(bill.total_minor, bill.currency), true],
    ...(bill.paid_minor > 0 ? ([["Paid", fmtMinor(-bill.paid_minor, bill.currency)], ["Outstanding", fmtMinor(outstanding, bill.currency), true]] as Array<[string, string, boolean?]>) : []),
  ]);
  if (bill.notes) drawSection(flow, "Notes", bill.notes);
  drawFooters(doc, [brand, branding.support_email ?? null, `Supplier bill ${bill.number}`].filter(Boolean).join("  ·  "), 48);
  return doc.render();
}

/* ── packing slip ───────────────────────────────────────────────────────── */

export interface PackingSlipInput {
  order_number: string;
  created_at: string;
  customer_name: string;
  ship_to: string[];
  carrier: string | null;
  service: string | null;
  tracking_number: string | null;
  items: Array<{ description: string; qty: number }>;
  notes?: string | null;
}

/** Packing slip: what is in the box, no prices. Letter size, same look as the other documents. */
export function renderPackingSlipPdf(slip: PackingSlipInput, branding: DocBranding, opts: RenderOptions = {}): Uint8Array {
  const d = docText(opts.locale);
  const brand = branding.brand_name?.trim() || opts.business?.trim() || d.t("pdf.packingSlip.name");
  const accent = hexColor(branding.primary_color) ?? [0.97, 0.45, 0.09];
  const docTitle = d.t("pdf.packingSlip.docTitle", { number: slip.order_number });
  const doc = new PdfDocument({ title: docTitle, author: brand, subject: docTitle });
  const meta: Array<[string, string]> = [[d.t("pdf.packingSlip.orderDate"), d.date(slip.created_at)]];
  if (slip.carrier) meta.push([d.t("pdf.packingSlip.carrier"), [slip.carrier, slip.service].filter(Boolean).join(" ")]);
  if (slip.tracking_number) meta.push([d.t("pdf.packingSlip.tracking"), slip.tracking_number]);
  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: d.t("pdf.packingSlip.title"), number: slip.order_number, accent, meta, text: d }, 48));
  drawParty(flow, d.t("pdf.packingSlip.shipTo"), [slip.customer_name, ...slip.ship_to]);
  flow.ensure(30);
  flow.page.rect(flow.margin, flow.y - 10, flow.width, 18, { fill: PANEL });
  flow.page.text(flow.margin + 6, flow.y + 3, d.t("pdf.packingSlip.item"), { size: 9, font: "Helvetica-Bold", color: INK });
  flow.page.text(flow.right - 6, flow.y + 3, d.t("pdf.packingSlip.qty"), { size: 9, font: "Helvetica-Bold", color: INK, align: "right" });
  flow.gap(22);
  for (const it of slip.items) {
    flow.ensure(18);
    flow.page.text(flow.margin + 6, flow.y, it.description.slice(0, 90), { size: 10, color: INK });
    flow.page.text(flow.right - 6, flow.y, String(it.qty), { size: 10, color: INK, align: "right" });
    flow.page.line(flow.margin, flow.y + 6, flow.right, flow.y + 6, { color: RULE });
    flow.gap(18);
  }
  if (slip.notes) {
    flow.gap(6);
    drawSection(flow, d.t("pdf.common.notes"), slip.notes);
  }
  flow.gap(10);
  drawSection(flow, d.t("pdf.packingSlip.returns"), d.t("pdf.packingSlip.returnsBody"));
  drawFooters(doc, [brand, branding.support_email ?? null, docTitle].filter(Boolean).join("  ·  "), 48, d);
  return doc.render();
}
