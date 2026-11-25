import { minorDigitsFor } from "@/lib/i18n/format";
import type { PayRun, PayRunLine } from "@/lib/workforce/pay-runs";
import { PdfDocument } from "./writer";
import { Flow, INK, MUTED, PANEL, drawFooters, drawHeader, drawParty, type DocBranding, type RenderOptions } from "./quote-document";

/**
 * Payslip for one line of an approved pay run. It records hours and gross pay
 * only: there is no tax, deduction or net pay line, and the document says so.
 */

export const PAYSLIP_NOTICE = [
  "This is a record of hours and gross pay from an approved pay run.",
  "It does not include tax, social contributions, pension or other deductions, and it is not a statement of net pay.",
];

function amount(minor: number, currency: string): string {
  const d = minorDigitsFor(currency);
  const [int, frac] = (Math.abs(minor) / 10 ** d).toFixed(d).split(".");
  return `${minor < 0 ? "-" : ""}${int.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${frac ? `.${frac}` : ""} ${currency}`;
}

const hours = (h: number) => `${(Math.round(h * 100) / 100).toString()} h`;

export function renderPayslipPdf(run: PayRun, line: PayRunLine, branding: DocBranding, opts: RenderOptions = {}): Uint8Array {
  const brand = branding.brand_name?.trim() || opts.business?.trim() || "Payslip";
  const hex = branding.primary_color && /^#[0-9a-f]{6}$/i.test(branding.primary_color) ? branding.primary_color : "#2978d6";
  const accent = [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255] as const;
  const doc = new PdfDocument({ title: `Payslip ${run.period_from} to ${run.period_to}`, author: brand, subject: "Payslip" });
  const meta: Array<[string, string]> = [["Period", `${run.period_from} to ${run.period_to}`], ...(run.pay_date ? ([["Pay date", run.pay_date]] as Array<[string, string]>) : []), ["Approved", (run.approved_at ?? "").slice(0, 10)]];
  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: "PAYSLIP", number: `Pay run ${run.number}`, accent, meta }, 48));
  drawParty(flow, "Employee", [line.display_name, line.role_title ?? "", (line.employment_type ?? "").replace("_", " ")]);

  const xHours = flow.right - 220;
  const xRate = flow.right - 110;
  const row = (label: string, h: string, rate: string, total: string, bold = false) => {
    flow.ensure(20);
    if (bold) flow.page.rect(flow.margin, flow.y - 11, flow.width, 18, { fill: PANEL });
    const font = bold ? ("Helvetica-Bold" as const) : ("Helvetica" as const);
    flow.page.text(flow.margin + 4, flow.y + 2, label, { size: 10, font, color: INK });
    if (h) flow.page.text(xHours, flow.y + 2, h, { size: 10, font, color: INK, align: "right" });
    if (rate) flow.page.text(xRate, flow.y + 2, rate, { size: 10, font, color: INK, align: "right" });
    flow.page.text(flow.right - 4, flow.y + 2, total, { size: 10, font, color: INK, align: "right" });
    flow.y += 20;
  };
  row("Description", "Hours", "Rate", "Amount", true);
  const rate = line.hourly_rate_minor;
  const overtimeMinor = Math.round(line.overtime_hours * rate * 1.5);
  const leaveMinor = Math.round(line.paid_leave_hours * rate);
  // The frozen gross is authoritative; ordinary pay takes any rounding so the lines always add up to it.
  row("Ordinary hours", hours(line.regular_hours), amount(rate, line.currency), amount(line.gross_minor - overtimeMinor - leaveMinor, line.currency));
  if (line.overtime_hours > 0) row("Overtime (1.5 times)", hours(line.overtime_hours), amount(Math.round(rate * 1.5), line.currency), amount(overtimeMinor, line.currency));
  if (line.paid_leave_hours > 0) row("Paid leave", hours(line.paid_leave_hours), amount(rate, line.currency), amount(leaveMinor, line.currency));
  if (line.unpaid_leave_hours > 0) row("Unpaid leave", hours(line.unpaid_leave_hours), "", amount(0, line.currency));
  row("Gross pay", "", "", amount(line.gross_minor, line.currency), true);
  if (line.reimbursement_minor > 0) {
    flow.gap(6);
    row("Expense reimbursements (not pay)", "", "", amount(line.reimbursement_minor, line.currency));
  }
  flow.gap(10);
  for (const l of PAYSLIP_NOTICE) {
    flow.ensure(14);
    flow.page.text(flow.margin, flow.y, l, { size: 8.5, color: MUTED });
    flow.y += 13;
  }
  drawFooters(doc, `${brand} · Payslip ${run.period_from} to ${run.period_to}`, 48);
  return doc.render();
}
