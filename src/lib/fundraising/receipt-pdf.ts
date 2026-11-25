import { minorToText } from "@/lib/money/minor";
import { PdfDocument } from "@/lib/pdf/writer";
import { Flow, drawFooters, drawHeader, drawParty, drawSection, drawTotals, fmtDateOnly, MUTED, PANEL, RULE, INK } from "@/lib/pdf/quote-document";

/** "1,234.50 USD", "1,200 JPY": grouped, in the currency's own minor digits. */
function fmtMinor(minor: number, currency: string): string {
  const [int, frac] = minorToText(Math.abs(Number(minor) || 0), currency).split(".");
  return `${Number(minor) < 0 ? "-" : ""}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""} ${currency}`;
}

/** Donation receipt PDF (pure renderer; same look as invoices). */

export interface ReceiptGiftLine {
  date: string;
  description: string;
  amount_minor: number;
}

export interface ReceiptDocInput {
  number: string;
  kind: "single" | "annual";
  status: string;
  tax_year: number;
  currency: string;
  amount_minor: number;
  issued_at: string;
  country: string;
  legal_text: string;
  org: { name: string; address?: string | null; registration_number?: string | null; tax_id?: string | null; signatory?: string | null; support_email?: string | null; primary_color?: string | null };
  donor: { name: string; email?: string | null; address?: string | null; tax_id?: string | null };
  gifts: ReceiptGiftLine[];
  replaces_number?: string | null;
  void_reason?: string | null;
}

function hexColor(c: string | null | undefined): readonly [number, number, number] | null {
  if (!c || !/^#[0-9a-f]{6}$/i.test(c)) return null;
  return [parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255];
}

const REG_LABEL: Record<string, string> = { IN: "80G registration", US: "Registration", UK: "Charity number", OTHER: "Registration" };
const TAX_LABEL: Record<string, string> = { IN: "PAN", US: "EIN", UK: "Tax reference", OTHER: "Tax ID" };

export function renderReceiptPdf(r: ReceiptDocInput): Uint8Array {
  const brand = r.org.name.trim() || "Donation receipt";
  const accent = hexColor(r.org.primary_color) ?? [0.09, 0.55, 0.36];
  const label = r.kind === "annual" ? "ANNUAL RECEIPT" : "DONATION RECEIPT";
  const doc = new PdfDocument({ title: `Receipt ${r.number}`, author: brand, subject: `${label.toLowerCase()} ${r.number}` });
  const meta: Array<[string, string]> = [
    ["Issued", fmtDateOnly(r.issued_at)],
    [r.country === "IN" ? "Financial year" : "Tax year", r.country === "IN" ? `${r.tax_year}-${String((r.tax_year + 1) % 100).padStart(2, "0")}` : String(r.tax_year)],
  ];
  if (r.status !== "issued") meta.push(["Status", r.status.toUpperCase()]);
  if (r.replaces_number) meta.push(["Replaces", r.replaces_number]);
  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: label, number: r.number, accent, meta }, 48));

  const orgLines = [brand, ...(r.org.address ? r.org.address.split(/\n|,\s*/).slice(0, 4) : [])];
  if (r.org.registration_number) orgLines.push(`${REG_LABEL[r.country] ?? "Registration"}: ${r.org.registration_number}`);
  if (r.org.tax_id) orgLines.push(`${TAX_LABEL[r.country] ?? "Tax ID"}: ${r.org.tax_id}`);
  drawParty(flow, "Received by", orgLines);
  const donorLines = [r.donor.name, r.donor.email ?? "", ...(r.donor.address ? r.donor.address.split(/\n/).slice(0, 3) : [])];
  if (r.donor.tax_id) donorLines.push(`${TAX_LABEL[r.country] ?? "Tax ID"}: ${r.donor.tax_id}`);
  drawParty(flow, "Received from", donorLines);

  // Gifts table.
  const x0 = flow.margin;
  flow.ensure(24);
  flow.page.rect(x0, flow.y - 11, flow.width, 18, { fill: PANEL });
  flow.page.text(x0 + 6, flow.y + 1, "DATE", { size: 8, font: "Helvetica-Bold", color: MUTED });
  flow.page.text(x0 + 90, flow.y + 1, "DESCRIPTION", { size: 8, font: "Helvetica-Bold", color: MUTED });
  flow.page.text(flow.right, flow.y + 1, "AMOUNT", { size: 8, font: "Helvetica-Bold", color: MUTED, align: "right" });
  flow.y += 18;
  for (const g of r.gifts.slice(0, 400)) {
    flow.ensure(20);
    flow.page.text(x0 + 6, flow.y + 4, fmtDateOnly(g.date), { size: 9.5, color: INK });
    const { nextY } = flow.page.textBlock(x0 + 90, flow.y + 4, g.description, { size: 9.5, maxWidth: flow.width - 200, lineHeight: 12, color: INK, maxLines: 2 });
    flow.page.text(flow.right, flow.y + 4, fmtMinor(g.amount_minor, r.currency), { size: 9.5, align: "right", color: INK });
    flow.y = Math.max(nextY, flow.y + 13) + 4;
    flow.page.line(x0, flow.y - 4, flow.right, flow.y - 4, { color: RULE });
  }
  flow.gap(6);
  drawTotals(flow, [["Total received", fmtMinor(r.amount_minor, r.currency), true]]);
  drawSection(flow, "Tax information", r.legal_text);
  if (r.void_reason) drawSection(flow, "Void", `This receipt is void: ${r.void_reason}`);
  if (r.org.signatory) drawSection(flow, "Authorised signatory", r.org.signatory);
  drawFooters(doc, [brand, r.org.support_email ?? null, `Receipt ${r.number}`].filter(Boolean).join("  ·  "), 48);
  return doc.render();
}
