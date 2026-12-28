import { createHash } from "crypto";
import { getMessages, interpolate, type Locale, type TVars } from "@/lib/i18n";
import { getPdfI18n, pdfLocale, pdfSafe, type PdfKey } from "@/lib/i18n/pdf";
import { minorDigitsFor, minorToMajor, type PostalAddress } from "@/lib/i18n/format";
import { pdf as PDF_EN } from "@/lib/i18n/locales/docs/source/pdf";
import { CONSENT_TEXT } from "./consent-text";
import { PdfDocument, measureText, type PdfFont, type PdfPage, type Rgb } from "./writer";
import { outstandingOf } from "@/lib/money/credits";

/**
 * Quote / invoice PDF renderers (pure: no DB, no clock).
 *
 * `renderQuotePdf(quote, null, …)` is the unsigned document; its SHA-256 is the
 * fingerprint stored at acceptance time. `renderQuotePdf(quote, stamp, …)`
 * appends the e-signature block (signer, typed signature, timestamps, IP/UA,
 * consent text + terms version and the unsigned fingerprint). Rendering is
 * deterministic so the stamped bytes can be re-produced and re-hashed later.
 */

export interface DocLineItem {
  description: string;
  qty: number;
  unit_minor: number;
  tax_rate_bp?: number;
  tax_rate_id?: string | null;
  tax_rate_ids?: string[];
}

export interface DocTaxRow {
  name: string;
  rate_bp: number;
  taxable_minor: number;
  tax_minor: number;
}

/** Party details printed under the names (issuer and customer). */
export interface DocParties {
  /** e.g. "VAT ID: GB123" — label + number of the issuing business. */
  issuer_tax_label?: string | null;
  issuer_tax_number?: string | null;
  contact_tax_number?: string | null;
  /** Free text or JSON address object ({line1, line2, city, region, postal_code, country}). */
  contact_billing_address?: string | null;
  /** Labels for tax rates referenced by line items (id → "GST 10%"). */
  rate_labels?: Record<string, string>;
  /** Regime legends (reverse charge, composition, exemption...) printed under the totals. */
  legends?: string[];
  /** Place of supply (e.g. state code / country) printed with the legends. */
  place_of_supply?: string | null;
}

/** Turn a stored billing address (JSON object or plain text) into printable lines. */
export function addressLines(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const t = raw.trim();
  if (!t) return [];
  if (t.startsWith("{")) {
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      const pick = (k: string) => (typeof o[k] === "string" && (o[k] as string).trim() ? (o[k] as string).trim() : null);
      const cityLine = [pick("city"), pick("region"), pick("postal_code") ?? pick("postcode") ?? pick("zip")].filter(Boolean).join(", ");
      return [pick("line1") ?? pick("street"), pick("line2"), cityLine || null, pick("country")].filter((x): x is string => Boolean(x));
    } catch {
      /* plain text below */
    }
  }
  return t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 6);
}

export interface QuoteDocInput {
  number: string;
  status: string;
  currency: string;
  items: DocLineItem[];
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  valid_until: string | null;
  terms_version: string | null;
  terms_text: string | null;
  notes: string | null;
  contact_name: string | null;
  contact_email?: string | null;
  created_at: string;
  sent_at?: string | null;
  accepted_at?: string | null;
  current_version?: number;
  tax_breakdown?: DocTaxRow[];
  parties?: DocParties;
}

export interface InvoiceDocInput {
  number: string;
  status: string;
  currency: string;
  items: DocLineItem[];
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  paid_minor: number;
  /** Issued credit notes. */
  credited_minor?: number;
  due_at: string | null;
  notes: string | null;
  contact_name: string | null;
  contact_email?: string | null;
  created_at: string;
  sent_at?: string | null;
  paid_at?: string | null;
  quote_number?: string | null;
  tax_breakdown?: DocTaxRow[];
  parties?: DocParties;
  terms_days?: number | null;
}

/** Everything stamped onto an accepted quote. */
export interface SignatureStamp {
  name: string;
  email: string;
  signature_text: string | null;
  /** ISO timestamp of acceptance. */
  signed_at: string;
  ip: string | null;
  user_agent: string | null;
  consent_terms_version: string | null;
  consent_terms_text: string | null;
  /** SHA-256 hex of the unsigned document bytes. */
  document_hash: string;
}

export interface DocBranding {
  brand_name: string;
  support_email?: string | null;
  primary_color?: string | null;
}

export interface RenderOptions {
  /** Public copies: print "IP and device recorded" instead of the raw IP / user agent. */
  redactEvidence?: boolean;
  /** IANA zone for the "local" timestamp in the signature block. */
  timezone?: string | null;
  /** Name of the issuing business when branding has none. */
  business?: string | null;
  /**
   * Label language. Omitted / "en" / a locale the WinAnsi writer cannot draw
   * (ar, hi, ja, zh) all render the original English bytes exactly.
   */
  locale?: string | null;
}

export { CONSENT_TEXT };

/* ─── localisation ───────────────────────────────────────────────────────── */

/**
 * Labels + formatters for one PDF. The English instance reproduces the
 * pre-localisation output byte-for-byte (legacy `fmtMinor` / `fmtDateOnly` /
 * `addressLines`), because accepted quotes are fingerprinted by the SHA-256 of
 * the rendered bytes. Only labels are translated; customer data is untouched
 * and the e-signature consent text stays English everywhere.
 */
export interface DocText {
  /** Effective PDF locale (after the WinAnsi fallback). */
  readonly locale: Locale;
  /** True on the legacy English path — layout tweaks for long labels are skipped. */
  readonly en: boolean;
  /** Intl tag for the locale ("fr-FR"). */
  readonly tag: string;
  t(key: PdfKey, vars?: TVars): string;
  money(minor: number, currency: string): string;
  /** Calendar date (UTC day, like the English ISO date). */
  date(iso: string | null | undefined): string;
  /** Compact numeric date for table cells. */
  shortDate(iso: string | null | undefined): string;
  /** Billing address lines (JSON object → country-aware order; plain text as-is). */
  address(raw: string | null | undefined): string[];
  /** Status word for the header meta ("partially_paid" → "partially paid"). */
  status(status: string): string;
  /** Per-line tax rate label when no named rate exists ("8.25%"). */
  lineRate(bp: number): string;
  /** Rate number inside "{name} {rate}% on {amount}" ("8.25", "20"). */
  rate(bp: number): string;
}

const docTextCache = new Map<Locale, DocText>();

/** Text helper for `locale` (falls back to English for unsupported scripts). */
export function docText(locale?: string | null): DocText {
  const l = pdfLocale(locale);
  const hit = docTextCache.get(l);
  if (hit) return hit;
  const en = l === "en";
  const base = PDF_EN as Record<string, string | undefined>;
  const messages = (en ? PDF_EN : getMessages(l, "docs")) as Record<string, string | undefined>;
  const i18n = getPdfI18n(l);
  const tag = i18n.tag;
  const label = (key: string): string | undefined => {
    const raw = messages[key] ?? base[key];
    return raw === undefined ? undefined : en ? raw : pdfSafe(raw);
  };
  const nf = (opts: Intl.NumberFormatOptions) => {
    const f = new Intl.NumberFormat(tag, opts);
    return (n: number) => pdfSafe(f.format(n));
  };
  const pct2 = nf({ style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num2 = nf({ maximumFractionDigits: 2 });
  const short = new Intl.DateTimeFormat(tag, { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" });
  const text: DocText = {
    locale: l,
    en,
    tag,
    // Vars are interpolated after pdfSafe so customer data prints exactly as before.
    t: (key, vars) => interpolate(label(key) ?? key, vars),
    money: en ? fmtMinor : (minor, currency) => i18n.money(minor, currency),
    date: en ? fmtDateOnly : (iso) => i18n.date(iso, "UTC"),
    shortDate: en
      ? fmtDateOnly
      : (iso) => {
          if (!iso) return "—";
          const d = new Date(iso);
          return Number.isNaN(d.getTime()) ? "—" : pdfSafe(short.format(d));
        },
    address: en ? addressLines : (raw) => localizedAddressLines(raw, i18n.addressLines),
    status: (s) => (en ? undefined : label(`pdf.status.${s}`)) ?? s.replace(/_/g, " "),
    lineRate: en ? (bp) => `${((bp ?? 0) / 100).toFixed(2)}%` : (bp) => pct2((bp ?? 0) / 10000),
    rate: en ? (bp) => (bp / 100).toFixed(2).replace(/\.?0+$/, "") : (bp) => num2(bp / 100),
  };
  docTextCache.set(l, text);
  return text;
}

/** The English (legacy, fingerprint-stable) text helper. */
export const EN_TEXT: DocText = docText("en");

/** Stored billing address → lines in the country's postal order; plain text prints as-is. */
function localizedAddressLines(raw: string | null | undefined, format: (a: PostalAddress) => string[]): string[] {
  const t = raw?.trim();
  if (!t) return [];
  if (t.startsWith("{")) {
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      const pick = (k: string) => (typeof o[k] === "string" && (o[k] as string).trim() ? (o[k] as string).trim() : null);
      const lines = format({
        line1: pick("line1") ?? pick("street"),
        line2: pick("line2"),
        city: pick("city"),
        region: pick("region"),
        postalCode: pick("postal_code") ?? pick("postcode") ?? pick("zip") ?? pick("postalCode"),
        country: pick("country"),
      });
      if (lines.length > 0) return lines;
    } catch {
      /* plain text below */
    }
  }
  return addressLines(raw);
}

/** Largest font size ≤ `size` at which `text` fits in `maxWidth` (never below 60 %). */
export function fitSize(text: string, maxWidth: number, size: number, font: PdfFont = "Helvetica"): number {
  const w = measureText(text, size, font);
  if (w <= maxWidth || w === 0) return size;
  return Math.max(size * 0.6, Math.floor(((size * maxWidth) / w) * 10) / 10);
}

/* ─── helpers ────────────────────────────────────────────────────────────── */

export const INK: Rgb = [0.1, 0.1, 0.12];
export const MUTED: Rgb = [0.45, 0.45, 0.5];
export const RULE: Rgb = [0.82, 0.82, 0.85];
export const PANEL: Rgb = [0.96, 0.96, 0.97];

export function documentHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function fmtMinor(minor: number, currency: string): string {
  const n = minorToMajor(minor, currency);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const [int, frac] = abs.toFixed(minorDigitsFor(currency)).split(".");
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${grouped}${frac ? `.${frac}` : ""} ${currency}`;
}

function isValidTz(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function fmtDateOnly(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toISOString().slice(0, 10);
}

/** "2026-11-02 14:05:09 UTC" or the same instant in `tz` with its short zone name. */
export function fmtInstant(iso: string, tz: string | null | undefined): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const zone = tz && isValidTz(tz) ? tz : "UTC";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "short",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")} ${get("timeZoneName") || zone}`;
}

function hexColor(c: string | null | undefined): Rgb | null {
  if (!c || !/^#[0-9a-f]{6}$/i.test(c)) return null;
  return [parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255];
}

/** Simple flowing layout cursor with automatic page breaks. */
export class Flow {
  page: PdfPage;
  y: number;
  readonly margin = 48;
  readonly top = 48;
  readonly bottom = 64;
  constructor(
    readonly doc: PdfDocument,
    private readonly onNewPage: (p: PdfPage) => number
  ) {
    this.page = doc.addPage();
    this.y = this.onNewPage(this.page);
  }
  get width(): number {
    return this.doc.width - this.margin * 2;
  }
  get right(): number {
    return this.doc.width - this.margin;
  }
  ensure(space: number): void {
    if (this.y + space > this.doc.height - this.bottom) {
      this.page = this.doc.addPage();
      this.y = this.onNewPage(this.page);
    }
  }
  gap(n: number): void {
    this.y += n;
  }
}

export interface HeaderSpec {
  brand: string;
  kindLabel: string;
  number: string;
  accent: Rgb;
  meta: Array<[string, string]>;
  /** Localised documents only: lets long titles / meta values shrink or shift instead of overlapping. */
  text?: DocText;
}

export function drawHeader(page: PdfPage, spec: HeaderSpec, margin: number): number {
  const right = page.width - margin;
  const localized = spec.text !== undefined && !spec.text.en;
  page.rect(0, 0, page.width, 6, { fill: spec.accent });
  page.text(margin, 48 + 14, spec.brand, { size: 16, font: "Helvetica-Bold", color: INK });
  // Long localised titles ("GEHEIMHALTUNGSVEREINBARUNG") shrink to the space the brand leaves.
  const kindSize = localized ? fitSize(spec.kindLabel, right - margin - measureText(spec.brand, 16, "Helvetica-Bold") - 24, 22, "Helvetica-Bold") : 22;
  page.text(right, 48 + 14, spec.kindLabel, { size: kindSize, font: "Helvetica-Bold", color: spec.accent, align: "right" });
  page.text(right, 48 + 30, spec.number, { size: 11, font: "Helvetica", color: MUTED, align: "right" });
  let y = 48 + 48;
  for (const [k, v] of spec.meta) {
    // Localised dates ("12 de nov. de 2026") can be wider than the value column: move the label left.
    const labelX = localized ? right - Math.max(120, measureText(v, 9) + 10) : right - 120;
    page.text(labelX, y, k, { size: 9, color: MUTED, align: "right" });
    page.text(right, y, v, { size: 9, color: INK, align: "right" });
    y += 13;
  }
  page.line(margin, y + 4, right, y + 4, { color: RULE });
  return y + 20;
}

export function drawFooters(doc: PdfDocument, label: string, margin: number, d: DocText = EN_TEXT): void {
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    p.line(margin, p.height - 44, p.width - margin, p.height - 44, { color: RULE });
    p.text(margin, p.height - 30, label, { size: 8, color: MUTED });
    p.text(p.width - margin, p.height - 30, d.t("pdf.common.page", { page: i + 1, pages: pages.length }), { size: 8, color: MUTED, align: "right" });
  });
}

export function drawParty(flow: Flow, title: string, lines: string[]): void {
  const clean = lines.filter((l) => l && l.trim());
  if (clean.length === 0) return;
  flow.ensure(16 + clean.length * 13);
  flow.page.text(flow.margin, flow.y, title.toUpperCase(), { size: 8, font: "Helvetica-Bold", color: MUTED });
  flow.y += 13;
  for (const l of clean) {
    flow.page.text(flow.margin, flow.y, l, { size: 10, color: INK });
    flow.y += 13;
  }
  flow.gap(8);
}

export const COLS = { qty: 60, unit: 90, tax: 80, amount: 100 } as const;

function lineTaxLabel(it: DocLineItem, labels?: Record<string, string>, d: DocText = EN_TEXT): string {
  const ids = it.tax_rate_ids && it.tax_rate_ids.length > 0 ? it.tax_rate_ids : it.tax_rate_id ? [it.tax_rate_id] : [];
  const named = ids.map((id) => labels?.[id]).filter((x): x is string => Boolean(x));
  if (named.length > 0) return named.join(" + ");
  return d.lineRate(it.tax_rate_bp ?? 0);
}

export function drawItemsTable(flow: Flow, items: DocLineItem[], currency: string, rateLabels?: Record<string, string>, d: DocText = EN_TEXT): void {
  const x0 = flow.margin;
  const xAmount = flow.right;
  const xTax = xAmount - COLS.amount;
  const xUnit = xTax - COLS.tax;
  const xQty = xUnit - COLS.unit;
  const descWidth = xQty - COLS.qty - x0 - 8;
  // Localised headings shrink to their column rather than running into the neighbour.
  const head = (text: string, colWidth: number) => (d.en ? 8 : fitSize(text, colWidth - 8, 8, "Helvetica-Bold"));

  const header = () => {
    flow.ensure(24);
    flow.page.rect(x0, flow.y - 11, flow.width, 18, { fill: PANEL });
    const cols: Array<[number, string, number]> = [
      [xQty, d.t("pdf.common.colQty"), COLS.qty],
      [xUnit, d.t("pdf.common.colUnit"), COLS.unit],
      [xTax, d.t("pdf.common.colTax"), COLS.tax],
      [xAmount, d.t("pdf.common.colAmount"), COLS.amount],
    ];
    const desc = d.t("pdf.common.colDescription");
    flow.page.text(x0 + 6, flow.y + 1, desc, { size: head(desc, descWidth), font: "Helvetica-Bold", color: MUTED });
    for (const [x, label, w] of cols) flow.page.text(x, flow.y + 1, label, { size: head(label, w), font: "Helvetica-Bold", color: MUTED, align: "right" });
    flow.y += 18;
  };
  header();

  if (items.length === 0) {
    flow.page.text(x0 + 6, flow.y + 4, d.t("pdf.common.noLineItems"), { size: 10, color: MUTED });
    flow.y += 20;
  }

  for (const it of items) {
    const lineMinor = Math.floor(Number(it.qty) * Number(it.unit_minor) + 0.5);
    const needed = 16 * Math.max(1, Math.ceil(it.description.length / 60)) + 8;
    const before = flow.y;
    flow.ensure(needed);
    if (flow.y !== before) header();
    const { nextY } = flow.page.textBlock(x0 + 6, flow.y + 4, it.description, { size: 10, maxWidth: descWidth, lineHeight: 13, color: INK });
    flow.page.text(xQty, flow.y + 4, String(Number(it.qty)), { size: 10, align: "right", color: INK });
    flow.page.text(xUnit, flow.y + 4, d.money(it.unit_minor, currency), { size: 10, align: "right", color: INK });
    flow.page.text(xTax, flow.y + 4, lineTaxLabel(it, rateLabels, d), { size: 8.5, align: "right", color: INK });
    flow.page.text(xAmount, flow.y + 4, d.money(lineMinor, currency), { size: 10, align: "right", color: INK });
    flow.y = Math.max(nextY, flow.y + 13) + 4;
    flow.page.line(x0, flow.y - 4, flow.right, flow.y - 4, { color: RULE });
  }
}

export function drawTotals(flow: Flow, rows: Array<[string, string, boolean?]>, d: DocText = EN_TEXT): void {
  flow.ensure(rows.length * 16 + 10);
  // Amounts are right-aligned by measured width; on localised documents the label
  // column steps left when a longer number would otherwise run into it.
  const widest = d.en ? 0 : Math.max(0, ...rows.map(([, value, bold]) => measureText(value, bold ? 11 : 10, bold ? "Helvetica-Bold" : "Helvetica")));
  const labelX = flow.right - Math.max(COLS.amount, widest + 4) - 10;
  for (const [label, value, bold] of rows) {
    flow.page.text(labelX, flow.y + 4, label, { size: bold ? 11 : 10, font: bold ? "Helvetica-Bold" : "Helvetica", color: bold ? INK : MUTED, align: "right" });
    flow.page.text(flow.right, flow.y + 4, value, { size: bold ? 11 : 10, font: bold ? "Helvetica-Bold" : "Helvetica", color: INK, align: "right" });
    flow.y += 16;
  }
  flow.gap(10);
}

export function drawSection(flow: Flow, title: string, body: string, opts: { size?: number } = {}): void {
  const text = body.trim();
  if (!text) return;
  flow.ensure(40);
  flow.page.text(flow.margin, flow.y, title.toUpperCase(), { size: 8, font: "Helvetica-Bold", color: MUTED });
  flow.y += 13;
  // Paragraph by paragraph so page breaks land between lines, not mid-block.
  for (const para of text.split(/\n{2,}/)) {
    const size = opts.size ?? 9.5;
    const lines = para.split("\n");
    for (const line of lines) {
      flow.ensure(size * 1.4);
      const { nextY } = flow.page.textBlock(flow.margin, flow.y, line, { size, maxWidth: flow.width, lineHeight: size * 1.4, color: INK });
      // textBlock may wrap to several lines; recheck bounds for the next one.
      flow.y = nextY;
    }
    flow.gap(6);
  }
  flow.gap(6);
}

export const REDACTED_EVIDENCE = "IP and device recorded";

export type SignatureRow = [string, string, { font?: PdfFont; size?: number }?];

/**
 * The evidence panel shared by quotes and signed documents. On the English
 * path the labels are drawn as single lines exactly as before; localised
 * labels that are wider than the 110 pt label column wrap inside it.
 */
export function drawSignaturePanel(flow: Flow, heading: string, rows: SignatureRow[], d: DocText = EN_TEXT): void {
  const x = flow.margin;
  const inner = x + 12;
  const labelW = 110;
  const valueX = inner + labelW;
  const valueW = flow.width - labelW - 24;
  const labelOpts = { size: 8.5, maxWidth: labelW - 6, lineHeight: 8.5 * 1.25 };

  // Measure first so the panel height is exact.
  const measure = new PdfDocument({ width: flow.doc.width, height: flow.doc.height }).addPage();
  let h = 20;
  for (const [label, value, o] of rows) {
    const size = o?.size ?? 9.5;
    const r = measure.textBlock(0, 0, value, { size, font: o?.font, maxWidth: valueW, lineHeight: size * 1.3 });
    const labelH = d.en ? 0 : measure.textBlock(0, 0, label, labelOpts).nextY;
    h += Math.max(size * 1.3, r.nextY, labelH) + 4;
  }
  h += 24;
  flow.ensure(h);
  const top = flow.y;
  let y = top + 20;
  flow.page.rect(x, top, flow.width, h, { fill: PANEL, stroke: RULE });
  const headingSize = d.en ? 9 : fitSize(heading, flow.width - 24, 9, "Helvetica-Bold");
  flow.page.text(inner, y, heading, { size: headingSize, font: "Helvetica-Bold", color: [0.05, 0.45, 0.25] });
  y += 18;
  for (const [label, value, o] of rows) {
    const size = o?.size ?? 9.5;
    let labelBottom = y;
    if (d.en) flow.page.text(inner, y, label, { size: 8.5, color: MUTED });
    else labelBottom = y + flow.page.textBlock(inner, y, label, { ...labelOpts, color: MUTED }).nextY - y;
    const r = flow.page.textBlock(valueX, y, value, { size, font: o?.font, maxWidth: valueW, lineHeight: size * 1.3, color: INK });
    y = Math.max(y + size * 1.3, r.nextY, labelBottom) + 4;
  }
  flow.y = top + h + 12;
}

function drawSignature(flow: Flow, stamp: SignatureStamp, tz: string | null | undefined, redact = false, d: DocText = EN_TEXT): void {
  const rows: SignatureRow[] = [
    [d.t("pdf.sign.signedBy"), `${stamp.name} <${stamp.email}>`],
    [d.t("pdf.sign.signature"), stamp.signature_text?.trim() || stamp.name, { font: "Helvetica-Oblique", size: 15 }],
    // Evidence timestamps stay ISO-style in every locale (unambiguous, sortable).
    [d.t("pdf.sign.signedAtUtc"), fmtInstant(stamp.signed_at, "UTC")],
  ];
  if (tz && tz !== "UTC") rows.push([d.t("pdf.sign.signedAtZone", { zone: tz }), fmtInstant(stamp.signed_at, tz)]);
  if (redact) {
    rows.push([d.t("pdf.sign.evidence"), d.en ? REDACTED_EVIDENCE : d.t("pdf.sign.evidenceRedacted")]);
  } else {
    rows.push([d.t("pdf.sign.ip"), stamp.ip || "—"]);
    rows.push([d.t("pdf.sign.userAgent"), stamp.user_agent || "—"]);
  }
  rows.push([d.t("pdf.sign.termsVersion"), stamp.consent_terms_version || "—"]);
  // The consent wording is the legal evidence snapshot: English in every locale.
  rows.push([d.t("pdf.sign.consent"), CONSENT_TEXT]);
  rows.push([d.t("pdf.sign.documentHash"), stamp.document_hash]);
  drawSignaturePanel(flow, d.t("pdf.sign.acceptedHeading"), rows, d);
}

/** Totals rows: one line per tax rate when a breakdown exists, else a single "Tax" line. */
export function taxRows(taxMinor: number, currency: string, breakdown?: DocTaxRow[], d: DocText = EN_TEXT): Array<[string, string, boolean?]> {
  if (!breakdown || breakdown.length === 0) return [[d.t("pdf.common.tax"), d.money(taxMinor, currency)]];
  return breakdown.map((b) => [d.t("pdf.common.taxOn", { name: b.name, rate: d.rate(b.rate_bp), amount: d.money(b.taxable_minor, currency) }), d.money(b.tax_minor, currency)]);
}

export function issuerLines(p?: DocParties, d: DocText = EN_TEXT): string[] {
  if (!p?.issuer_tax_number) return [];
  return [d.t("pdf.common.taxIdValue", { label: p.issuer_tax_label?.trim() || d.t("pdf.common.taxId"), number: p.issuer_tax_number })];
}

export function customerLines(name: string | null | undefined, email: string | null | undefined, p?: DocParties, d: DocText = EN_TEXT): string[] {
  return [
    name ?? "",
    email ?? "",
    ...d.address(p?.contact_billing_address),
    p?.contact_tax_number ? d.t("pdf.common.taxIdValue", { label: d.t("pdf.common.taxId"), number: p.contact_tax_number }) : "",
  ];
}

/* ─── public renderers ───────────────────────────────────────────────────── */

export function renderQuotePdf(quote: QuoteDocInput, stamp: SignatureStamp | null, branding: DocBranding, opts: RenderOptions = {}): Uint8Array {
  const d = docText(opts.locale);
  const brand = branding.brand_name?.trim() || opts.business?.trim() || d.t("pdf.quote.name");
  const accent = hexColor(branding.primary_color) ?? [0.97, 0.45, 0.09];
  const doc = new PdfDocument({
    title: d.t("pdf.quote.docTitle", { number: quote.number }),
    author: brand,
    subject: d.t(stamp ? "pdf.quote.docTitleSigned" : "pdf.quote.docTitle", { number: quote.number }),
  });
  const statusLabel = stamp ? "accepted" : quote.status;
  const meta: Array<[string, string]> = [
    [d.t("pdf.common.date"), d.date(quote.sent_at ?? quote.created_at)],
    [d.t("pdf.quote.validUntil"), d.date(quote.valid_until)],
    [d.t("pdf.common.status"), d.status(statusLabel)],
  ];
  if (quote.current_version && quote.current_version > 1) meta.push([d.t("pdf.quote.revision"), String(quote.current_version)]);

  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: d.t("pdf.quote.title"), number: quote.number, accent, meta, text: d }, 48));

  if (issuerLines(quote.parties, d).length) drawParty(flow, d.t("pdf.common.from"), [brand, ...issuerLines(quote.parties, d)]);
  drawParty(flow, d.t("pdf.quote.preparedFor"), customerLines(quote.contact_name, quote.contact_email, quote.parties, d));
  drawItemsTable(flow, quote.items, quote.currency, quote.parties?.rate_labels, d);
  flow.gap(6);
  drawTotals(
    flow,
    [
      [d.t("pdf.common.subtotal"), d.money(quote.subtotal_minor, quote.currency)],
      ...taxRows(quote.tax_minor, quote.currency, quote.tax_breakdown, d),
      [d.t("pdf.common.total"), d.money(quote.total_minor, quote.currency), true],
    ],
    d
  );
  if (quote.parties?.legends?.length) drawSection(flow, d.t("pdf.common.tax"), quote.parties.legends.join("\n"), { size: 8.5 });
  if (quote.notes) drawSection(flow, d.t("pdf.common.notes"), quote.notes);
  if (quote.terms_text) drawSection(flow, quote.terms_version ? d.t("pdf.quote.termsVersion", { version: quote.terms_version }) : d.t("pdf.quote.terms"), quote.terms_text, { size: 8.5 });
  if (stamp) drawSignature(flow, stamp, opts.timezone, opts.redactEvidence === true, d);

  const footer = [
    brand,
    branding.support_email ? branding.support_email : null,
    stamp ? d.t("pdf.sign.footer", { hash: stamp.document_hash.slice(0, 16) }) : d.t("pdf.quote.docTitle", { number: quote.number }),
  ]
    .filter(Boolean)
    .join("  ·  ");
  drawFooters(doc, footer, 48, d);
  return doc.render();
}

export function renderInvoicePdf(invoice: InvoiceDocInput, branding: DocBranding, opts: RenderOptions = {}): Uint8Array {
  const d = docText(opts.locale);
  const brand = branding.brand_name?.trim() || opts.business?.trim() || d.t("pdf.invoice.name");
  const accent = hexColor(branding.primary_color) ?? [0.97, 0.45, 0.09];
  const docTitle = d.t("pdf.invoice.docTitle", { number: invoice.number });
  const doc = new PdfDocument({ title: docTitle, author: brand, subject: docTitle });
  const meta: Array<[string, string]> = [
    [d.t("pdf.common.date"), d.date(invoice.sent_at ?? invoice.created_at)],
    [d.t("pdf.common.due"), d.date(invoice.due_at)],
    [d.t("pdf.common.status"), d.status(invoice.status)],
  ];
  if (invoice.quote_number) meta.push([d.t("pdf.invoice.quote"), invoice.quote_number]);
  if (invoice.terms_days !== null && invoice.terms_days !== undefined) meta.push([d.t("pdf.invoice.terms"), invoice.terms_days === 0 ? d.t("pdf.invoice.dueOnReceipt") : d.t("pdf.invoice.net", { days: invoice.terms_days })]);

  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: d.t("pdf.invoice.title"), number: invoice.number, accent, meta, text: d }, 48));
  if (issuerLines(invoice.parties, d).length) drawParty(flow, d.t("pdf.common.from"), [brand, ...issuerLines(invoice.parties, d)]);
  drawParty(flow, d.t("pdf.common.billedTo"), customerLines(invoice.contact_name, invoice.contact_email, invoice.parties, d));
  drawItemsTable(flow, invoice.items, invoice.currency, invoice.parties?.rate_labels, d);
  flow.gap(6);
  const credited = invoice.credited_minor ?? 0;
  const outstanding = outstandingOf(invoice);
  const rows: Array<[string, string, boolean?]> = [
    [d.t("pdf.common.subtotal"), d.money(invoice.subtotal_minor, invoice.currency)],
    ...taxRows(invoice.tax_minor, invoice.currency, invoice.tax_breakdown, d),
    [d.t("pdf.common.total"), d.money(invoice.total_minor, invoice.currency), true],
  ];
  if (invoice.paid_minor > 0 || credited > 0) {
    if (credited > 0) rows.push([d.t("pdf.statement.credited"), d.money(credited, invoice.currency)]);
    if (invoice.paid_minor > 0) rows.push([d.t("pdf.common.paid"), d.money(invoice.paid_minor, invoice.currency)]);
    rows.push([d.t("pdf.invoice.balanceDue"), d.money(outstanding, invoice.currency), true]);
  }
  drawTotals(flow, rows, d);
  if (invoice.status === "paid" && invoice.paid_at && invoice.paid_minor > 0) {
    flow.ensure(20);
    flow.page.text(flow.margin, flow.y, d.t("pdf.invoice.paidInFull", { date: d.date(invoice.paid_at) }), { size: 10, font: "Helvetica-Bold", color: [0.05, 0.45, 0.25] });
    flow.gap(20);
  }
  if (invoice.parties?.legends?.length || invoice.parties?.place_of_supply)
    drawSection(
      flow,
      d.t("pdf.common.tax"),
      [...(invoice.parties.place_of_supply ? [d.t("pdf.invoice.placeOfSupply", { place: invoice.parties.place_of_supply })] : []), ...(invoice.parties.legends ?? [])].join("\n"),
      { size: 8.5 }
    );
  if (invoice.notes) drawSection(flow, d.t("pdf.common.notes"), invoice.notes);
  const footer = [brand, branding.support_email ?? null, docTitle].filter(Boolean).join("  ·  ");
  drawFooters(doc, footer, 48, d);
  return doc.render();
}
