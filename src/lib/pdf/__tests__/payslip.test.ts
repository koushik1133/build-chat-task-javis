import { describe, expect, it } from "vitest";
import { PAYSLIP_NOTICE, renderPayslipPdf } from "@/lib/pdf/payslip";
import type { PayRun, PayRunLine } from "@/lib/workforce/pay-runs";

const run: PayRun = { id: "r", number: 7, period_from: "2026-01-01", period_to: "2026-01-31", pay_date: "2026-02-03", timezone: "UTC", status: "approved", totals: { USD: 100 }, note: null, created_by: "u", approved_by: "u", approved_at: "2026-02-01T00:00:00Z", created_at: "2026-02-01T00:00:00Z" };
const line: PayRunLine = { id: "l", staff_id: "s", display_name: "Ana Tech", role_title: "Technician", employment_type: "full_time", currency: "USD", hourly_rate_minor: 2000, regular_hours: 10, overtime_hours: 2, paid_leave_hours: 8, unpaid_leave_hours: 0, gross_minor: 42000, reimbursement_minor: 500 };

describe("payslip", () => {
  it("prints hours, gross and the records-only notice, and claims no tax or net pay", () => {
    const text = Buffer.from(renderPayslipPdf(run, line, { brand_name: "Acme" })).toString("latin1");
    for (const s of ["PAYSLIP", "Ana Tech", "420.00 USD", "60.00 USD", "160.00 USD", "200.00 USD", "Gross pay", "5.00 USD"]) expect(text, s).toContain(s);
    expect(PAYSLIP_NOTICE.join(" ")).toContain("not a statement of net pay");
    expect(text).not.toMatch(/\((Net pay|Income tax|Tax withheld)/);
  });
  it("is deterministic and uses the currency's own decimals", () => {
    const jpy = renderPayslipPdf(run, { ...line, currency: "JPY", gross_minor: 42000, hourly_rate_minor: 2000 }, { brand_name: "Acme" });
    expect(Buffer.from(jpy).toString("latin1")).toContain("42,000 JPY");
    expect(renderPayslipPdf(run, line, { brand_name: "Acme" })).toEqual(renderPayslipPdf(run, line, { brand_name: "Acme" }));
  });
});
