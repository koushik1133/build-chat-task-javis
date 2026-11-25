import type { OwnerStatementDTO } from "@/lib/property/owners";
import { PdfDocument } from "./writer";
import { Flow, INK, MUTED, PANEL, drawFooters, drawHeader, drawParty, fitSize, fmtMinor, type DocBranding, type RenderOptions } from "./quote-document";

/** Owner statement of one property and month: what came in and went out for the whole property, then this owner's share. */
export function renderOwnerStatementPdf(s: OwnerStatementDTO, branding: DocBranding, opts: RenderOptions = {}): Uint8Array {
  const brand = branding.brand_name?.trim() || opts.business?.trim() || "Owner statement";
  const hex = branding.primary_color && /^#[0-9a-f]{6}$/i.test(branding.primary_color) ? branding.primary_color : "#2978d6";
  const accent = [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255] as const;
  const money = (m: number) => fmtMinor(m, s.currency);
  const share = `${(s.share_bp / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
  const title = `Owner statement ${s.period_key}`;
  const doc = new PdfDocument({ title, author: brand, subject: title });
  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: "OWNER STATEMENT", number: s.period_key, accent, meta: [["Month", s.period_key], ["Share", share], ["Currency", s.currency]] }, 48));
  drawParty(flow, "Owner", [s.owner_name, s.owner_email ?? ""]);
  drawParty(flow, "Property", [s.property_name]);

  const row = (left: string, middle: string, right: string, bold = false) => {
    flow.ensure(20);
    if (bold) flow.page.rect(flow.margin, flow.y - 11, flow.width, 18, { fill: PANEL });
    const font = bold ? ("Helvetica-Bold" as const) : ("Helvetica" as const);
    const x = flow.margin + (middle ? 84 : 4);
    if (middle) flow.page.text(flow.margin + 4, flow.y + 2, left, { size: 10, font, color: INK });
    const label = middle || left;
    flow.page.text(x, flow.y + 2, label, { size: fitSize(label, flow.right - 130 - x, 10, font), font, color: INK });
    flow.page.text(flow.right - 4, flow.y + 2, right, { size: 10, font, color: INK, align: "right" });
    flow.y += 20;
  };
  row("Date", "Item", "Whole property", true);
  if (s.lines.length === 0) row("Nothing came in or went out this month.", "", "");
  for (const l of s.lines) row(l.date, l.label, money(l.amount_minor));
  flow.gap(10);
  row("Your share", "", share, true);
  row("Collected", "", money(s.collected_minor));
  row("Management fee", "", money(-s.fee_minor));
  row("Repairs", "", money(-s.costs_minor));
  row("Net", "", money(s.net_minor), true);
  row("Brought forward", "", money(s.opening_minor));
  row(s.payable_minor < 0 ? "Carried into the next month" : "Payable to you", "", money(s.payable_minor), true);
  if (s.payout) {
    flow.gap(6);
    flow.ensure(14);
    flow.page.text(flow.margin, flow.y, `Paid ${money(s.payout.amount_minor)} on ${s.payout.paid_on} by ${s.payout.method}${s.payout.reference ? ` (${s.payout.reference})` : ""}`, { size: 9, color: MUTED });
  }
  drawFooters(doc, `${brand} · ${title}`, 48);
  return doc.render();
}
