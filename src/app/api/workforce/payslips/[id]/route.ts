import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { getBranding } from "@/lib/branding";
import { businessName } from "@/lib/money/quotes";
import { documentHash } from "@/lib/pdf/quote-document";
import { pdfResponse } from "@/lib/pdf/documents";
import { renderPayslipPdf } from "@/lib/pdf/payslip";
import { ownClockScope } from "@/lib/timeclock/http";
import { getPayslip } from "@/lib/workforce/pay-runs";
import { paramId, workforceError } from "@/lib/workforce/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — payslip PDF of one line of an approved pay run: the person themselves, an owner or an admin. Anything else looks like it does not exist. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await ownClockScope(req, false);
  if (!s.ok) return s.res;
  try {
    const d = s.scope.dataId;
    const slip = await getPayslip(d, await paramId(ctx));
    const manager = s.scope.role === "owner" || s.scope.role === "admin";
    if (!slip || (!manager && slip.line.staff_id !== s.staffId)) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const [branding, business] = await Promise.all([getBranding(d), businessName(d).catch(() => null)]);
    const bytes = renderPayslipPdf(slip.run, slip.line, branding, { business });
    if (slip.line.staff_id !== s.staffId) void recordAudit(s.scope, { action: "view", entity: "payslip", entityId: slip.line.id, after: { staff_id: slip.line.staff_id }, req }).catch(() => undefined);
    return pdfResponse({ bytes, filename: `payslip-${slip.run.period_from}-${slip.line.display_name}.pdf`, hash: documentHash(bytes), signed: false }, req.nextUrl.searchParams.get("download") ? "attachment" : "inline");
  } catch (err) {
    return workforceError(err, "payslips.GET");
  }
}
