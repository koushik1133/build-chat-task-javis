import { PdfDocument, measureText, type PdfFont, type Rgb } from "@/lib/pdf/writer";
import { CONSENT_TEXT, Flow, INK, documentHash, docText, drawFooters, drawHeader, drawSignaturePanel, fmtInstant, PANEL, RULE, type DocText, type SignatureRow } from "@/lib/pdf/quote-document";
import type { PdfKey } from "@/lib/i18n/pdf";
import { emailHint, type DocumentKind } from "./types";
import { parseInline, parseMarkdown, type InlineRun, type MdBlock } from "./markdown";

export * from "./markdown";

/**
 * Pure rendering for documents: merge-field substitution, a small markdown
 * parser and a deterministic markdown → PDF renderer built on the
 * dependency-free writer. No DB, no clock (timestamps come from the input).
 */

/* ─── merge fields ───────────────────────────────────────────────────────── */

/* ─── PDF ────────────────────────────────────────────────────────────────── */

export interface SignerStamp {
  name: string;
  email: string;
  role: string | null;
  signature_text: string | null;
  signed_at: string;
  ip: string | null;
  user_agent: string | null;
  consent_text: string | null;
}

export interface DocumentPdfInput {
  title: string;
  kind: DocumentKind;
  body_md: string;
  created_at: string;
  sent_at?: string | null;
  expires_at?: string | null;
  completed_at?: string | null;
  status: string;
  reference: string;
}

export interface DocumentBranding {
  brand_name: string;
  support_email?: string | null;
  primary_color?: string | null;
}

export interface DocumentRenderOptions {
  timezone?: string | null;
  business?: string | null;
  redactEvidence?: boolean;
  /** SHA-256 of the unsigned document; printed on every signature block. */
  documentHash?: string | null;
  /** Label language (omitted / "en" / ar·hi·ja·zh → the original English bytes). */
  locale?: string | null;
}

const KIND_KEY: Record<DocumentKind, PdfKey> = {
  contract: "pdf.document.kind.contract",
  proposal: "pdf.document.kind.proposal",
  nda: "pdf.document.kind.nda",
  letter: "pdf.document.kind.letter",
  form: "pdf.document.kind.form",
  other: "pdf.document.kind.other",
};

function hexColor(c: string | null | undefined): Rgb | null {
  if (!c || !/^#[0-9a-f]{6}$/i.test(c)) return null;
  return [parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255];
}

/** Word-wrap mixed bold/regular runs and draw them; returns nothing, advances the flow. */
function drawRuns(flow: Flow, runs: InlineRun[], size: number, x: number, maxWidth: number, color: Rgb = INK, baseBold = false): void {
  type Word = { text: string; font: PdfFont };
  const words: Word[] = [];
  for (const r of runs) {
    const font: PdfFont = r.bold || baseBold ? "Helvetica-Bold" : "Helvetica";
    for (const w of r.text.split(/\s+/).filter(Boolean)) words.push({ text: w, font });
  }
  const lh = size * 1.4;
  const space = measureText(" ", size);
  let line: Word[] = [];
  let width = 0;
  const emit = () => {
    flow.ensure(lh);
    let cx = x;
    for (const w of line) {
      flow.page.text(cx, flow.y, w.text, { size, font: w.font, color });
      cx += measureText(w.text, size, w.font) + space;
    }
    flow.y += lh;
    line = [];
    width = 0;
  };
  if (words.length === 0) {
    flow.y += lh;
    return;
  }
  for (const w of words) {
    const ww = measureText(w.text, size, w.font);
    if (line.length && width + space + ww > maxWidth) emit();
    width += (line.length ? space : 0) + ww;
    line.push(w);
  }
  if (line.length) emit();
}

function drawBlocks(flow: Flow, blocks: MdBlock[]): void {
  for (const b of blocks) {
    switch (b.type) {
      case "heading": {
        const size = b.level === 1 ? 16 : b.level === 2 ? 13 : 11;
        flow.ensure(size * 2.4);
        flow.gap(b.level === 1 ? 10 : 6);
        drawRuns(flow, b.runs, size, flow.margin, flow.width, INK, true);
        flow.gap(4);
        break;
      }
      case "paragraph":
        drawRuns(flow, b.runs, 10, flow.margin, flow.width);
        flow.gap(6);
        break;
      case "list": {
        const indent = 16;
        b.items.forEach((runs, i) => {
          flow.ensure(14);
          const marker = b.ordered ? `${i + 1}.` : "•";
          flow.page.text(flow.margin + 4, flow.y, marker, { size: 10, color: INK });
          drawRuns(flow, runs, 10, flow.margin + indent + 4, flow.width - indent - 4);
        });
        flow.gap(6);
        break;
      }
      case "table": {
        const cols = Math.max(...b.rows.map((r) => r.length));
        const colW = flow.width / cols;
        b.rows.forEach((row, ri) => {
          flow.ensure(16);
          if (ri === 0) flow.page.rect(flow.margin, flow.y - 10, flow.width, 15, { fill: PANEL });
          for (let c = 0; c < cols; c++) {
            const txt = parseInline(row[c] ?? "")
              .map((r) => r.text)
              .join("");
            flow.page.textBlock(flow.margin + c * colW + 4, flow.y, txt, { size: 9, font: ri === 0 ? "Helvetica-Bold" : "Helvetica", maxWidth: colW - 8, maxLines: 1, color: INK });
          }
          flow.y += 15;
          flow.page.line(flow.margin, flow.y - 10, flow.right, flow.y - 10, { color: RULE, width: 0.3 });
        });
        flow.gap(8);
        break;
      }
      case "rule":
        flow.ensure(12);
        flow.page.line(flow.margin, flow.y - 4, flow.right, flow.y - 4, { color: RULE });
        flow.gap(10);
        break;
    }
  }
}

function drawSignerBlock(flow: Flow, s: SignerStamp, docHash: string | null, tz: string | null | undefined, redact: boolean, d: DocText): void {
  const rows: SignatureRow[] = [
    // The public (signer) copy never prints the other signers' full addresses.
    [d.t("pdf.sign.signedBy"), `${s.name} <${redact ? emailHint(s.email) : s.email}>${s.role ? ` (${s.role})` : ""}`],
    [d.t("pdf.sign.signature"), s.signature_text?.trim() || s.name, { font: "Helvetica-Oblique", size: 15 }],
    [d.t("pdf.sign.signedAtUtc"), fmtInstant(s.signed_at, "UTC")],
  ];
  if (tz && tz !== "UTC") rows.push([d.t("pdf.sign.signedAtZone", { zone: tz }), fmtInstant(s.signed_at, tz)]);
  if (redact) rows.push([d.t("pdf.sign.evidence"), d.t("pdf.sign.evidenceRedacted")]);
  else {
    rows.push([d.t("pdf.sign.ip"), s.ip || "—"]);
    rows.push([d.t("pdf.sign.userAgent"), s.user_agent || "—"]);
  }
  // The consent text is the signer's evidence snapshot: printed exactly as recorded, never translated.
  rows.push([d.t("pdf.sign.consent"), s.consent_text || CONSENT_TEXT]);
  if (docHash) rows.push([d.t("pdf.sign.documentHash"), docHash]);
  drawSignaturePanel(flow, d.t("pdf.sign.signedHeading"), rows, d);
}

/**
 * Render a document. `stamps = null` is the unsigned document whose hash is
 * fingerprinted at signing time; with stamps, a "Signatures" section is
 * appended (one block per signer + the unsigned hash) on a new page.
 */
export function renderDocumentPdf(doc: DocumentPdfInput, stamps: SignerStamp[] | null, branding: DocumentBranding, opts: DocumentRenderOptions = {}): Uint8Array {
  const d = docText(opts.locale);
  const brand = branding.brand_name?.trim() || opts.business?.trim() || d.t("pdf.document.name");
  const accent = hexColor(branding.primary_color) ?? [0.97, 0.45, 0.09];
  const pdf = new PdfDocument({ title: doc.title, author: brand, subject: stamps ? d.t("pdf.document.subjectSigned", { title: doc.title }) : doc.title });
  const meta: Array<[string, string]> = [[d.t("pdf.common.date"), d.date(doc.sent_at ?? doc.created_at)]];
  if (doc.expires_at && !stamps) meta.push([d.t("pdf.document.signBy"), d.date(doc.expires_at)]);
  if (stamps && doc.completed_at) meta.push([d.t("pdf.document.completed"), d.date(doc.completed_at)]);
  // English printed the raw status word (no "_" → " " mapping); keep that exactly.
  meta.push([d.t("pdf.common.status"), d.en ? (stamps ? "signed" : doc.status) : d.status(stamps ? "signed" : doc.status)]);
  const kindLabel = d.t(KIND_KEY[doc.kind] ?? "pdf.document.kind.other");
  const flow = new Flow(pdf, (p) => drawHeader(p, { brand, kindLabel, number: doc.reference, accent, meta, text: d }, 48));

  flow.ensure(30);
  flow.page.text(flow.margin, flow.y + 6, doc.title, { size: 18, font: "Helvetica-Bold", color: INK });
  flow.y += 30;
  drawBlocks(flow, parseMarkdown(doc.body_md));

  if (stamps && stamps.length) {
    flow.page = pdf.addPage();
    flow.y = drawHeader(flow.page, { brand, kindLabel: d.t("pdf.document.signaturesTitle"), number: doc.reference, accent, meta, text: d }, 48);
    flow.page.text(flow.margin, flow.y + 4, d.t("pdf.document.certificate"), { size: 14, font: "Helvetica-Bold", color: INK });
    flow.y += 24;
    for (const s of stamps) drawSignerBlock(flow, s, opts.documentHash ?? null, opts.timezone, opts.redactEvidence === true, d);
  }

  const footer = [brand, branding.support_email ?? null, stamps && opts.documentHash ? d.t("pdf.sign.footer", { hash: opts.documentHash.slice(0, 16) }) : doc.reference].filter(Boolean).join("  ·  ");
  drawFooters(pdf, footer, 48, d);
  return pdf.render();
}

export { documentHash };
