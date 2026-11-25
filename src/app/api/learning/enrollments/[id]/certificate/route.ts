import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { learningErrorResponse } from "@/lib/learning/http";
import { certificatePdfResponse, getCertificateForEnrollment, renderCertificatePdf } from "@/lib/learning/certificates";
import { orgTimezone } from "@/lib/pdf/documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET — the enrolment's certificate PDF (staff copy). */
export async function GET(_req: NextRequest, ctx: Ctx) {
  try {
    const scope = await requireScope({ area: "knowledge", edit: false });
    const { id } = await ctx.params;
    const cert = await getCertificateForEnrollment(scope.dataId, id);
    if (!cert) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return certificatePdfResponse(await renderCertificatePdf(scope.dataId, cert, await orgTimezone(scope.dataId).catch(() => "UTC")));
  } catch (err) {
    return learningErrorResponse(err, "learning.certificate.GET");
  }
}
