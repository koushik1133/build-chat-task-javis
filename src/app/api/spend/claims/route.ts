import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";
import { SpendError } from "@/lib/spend/errors";
import { spendContext, spendError } from "@/lib/spend/http";
import { getStaffLite } from "@/lib/spend/people";
import { createClaim, listClaims } from "@/lib/spend/store";
import { ClaimInputSchema, isClaimStatus } from "@/lib/spend/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/spend/claims?view=mine|team|finance&status=&cursor=&limit=
 *   mine    — the caller's own claims (staff profile or login)
 *   team    — submitted claims waiting for the caller's decision
 *   finance — every claim (billing edit); `status=approved&reimbursable=1` for the payout queue
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const view = sp.get("view") ?? "mine";
  const s = await spendContext(req, { finance: view === "finance" });
  if (!s.ok) return s.res;
  const { scope, viewer } = s.ctx;
  try {
    const list = parseListParams(req.nextUrl, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid cursor" }, { status: 400 });
    const status = sp.get("status");
    const base = { status: isClaimStatus(status) ? status : null, cursor: list.cursor, limit: list.limit + 1 };
    const rows =
      view === "team"
        ? await listClaims(scope.dataId, { ...base, approverUserId: viewer.userId, includeOpenApprovals: viewer.canEditBilling })
        : view === "finance"
          ? await listClaims(scope.dataId, { ...base, reimbursable: sp.get("reimbursable") === "1", staffId: sp.get("staff_id") })
          : await listClaims(scope.dataId, { ...base, mine: { staffId: viewer.staffId, userId: viewer.userId } });
    // Team queue never lists the caller's own claims.
    const visible = view === "team" ? rows.filter((c) => c.claimant_user_id !== viewer.userId && (!viewer.staffId || c.staff_id !== viewer.staffId)) : rows;
    const pg = page(visible, list.limit, (r) => normaliseCursor({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ claims: pg.data, next_cursor: pg.next_cursor, me: { user_id: viewer.userId, staff_id: viewer.staffId, staff_name: s.ctx.staffName, finance: viewer.canEditBilling } });
  } catch (err) {
    return spendError(err, "spend.claims.GET");
  }
}

/** POST /api/spend/claims — new draft claim for the caller (finance may pass staff_id to file on someone's behalf). */
export async function POST(req: NextRequest) {
  const s = await spendContext(req, { write: true });
  if (!s.ok) return s.res;
  const { scope, viewer } = s.ctx;
  const body = await parseBody(req, ClaimInputSchema, 16_384);
  if (!body.ok) return body.res;
  try {
    let staffId = viewer.staffId;
    let claimant: string | null = scope.userId;
    if (body.data.staff_id && body.data.staff_id !== viewer.staffId) {
      if (!viewer.canEditBilling) throw new SpendError(403, "Only finance can file a claim for someone else.");
      if (!(await getStaffLite(scope.dataId, body.data.staff_id))) throw new SpendError(404, "Staff profile not found.");
      staffId = body.data.staff_id;
      claimant = null;
    }
    const claim = await createClaim(scope.dataId, body.data, { staffId, claimantUserId: claimant, source: "app", actorId: scope.userId });
    void recordAudit(scope, { action: "expense_claim.create", entity: "expense_claim", entityId: claim.id, after: { title: claim.title, staff_id: claim.staff_id }, req }).catch(() => undefined);
    return NextResponse.json({ claim }, { status: 201 });
  } catch (err) {
    return spendError(err, "spend.claims.POST");
  }
}
