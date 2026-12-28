import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId } from "@/lib/recruiting/http";
import { applicationAccess } from "@/lib/recruiting/access";
import { listTimeline, requireApplication } from "@/lib/recruiting/applications";
import { getCandidate } from "@/lib/recruiting/candidates";
import { listInterviews, syncSelfScheduled } from "@/lib/recruiting/interviews";
import { listOffers, syncOffer } from "@/lib/recruiting/offers";
import { listScorecardView } from "@/lib/recruiting/scorecards";
import { requirePosting } from "@/lib/recruiting/postings";
import { listAttachments } from "@/lib/attachments/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * GET /api/recruiting/applications/[id] — candidate drawer: application,
 * candidate, CV files, timeline, interviews, (blind) scorecards and offers.
 * Self-scheduled bookings and signed offers are reconciled on read.
 */
export async function GET(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ area: null, edit: false, bucket: "recruiting" });
  if (!s.ok) return s.res;
  try {
    const id = await paramId(ctx);
    const access = await applicationAccess(s.scope, id);
    const d = s.scope.dataId;
    if (access.canManage) {
      await syncSelfScheduled(d, id).catch(() => 0);
      for (const o of await listOffers(d, id)) if (o.status === "sent") await syncOffer(d, o.id, { actorId: s.scope.userId, orgId: s.scope.orgId }).catch(() => null);
    }
    const app = await requireApplication(d, id);
    const [candidate, posting, timeline, interviews, scorecards, offers, files] = await Promise.all([
      getCandidate(d, app.candidate_id),
      requirePosting(d, app.posting_id),
      access.canManage || s.scope.can("team", false) ? listTimeline(d, id, { blind: !access.seeAllScorecards }) : Promise.resolve([]),
      listInterviews(d, id),
      listScorecardView(d, id, { userId: s.scope.userId, seeAll: access.seeAllScorecards }),
      s.scope.can("team", false) ? listOffers(d, id) : Promise.resolve([]),
      listAttachments(d, "candidate", app.candidate_id),
    ]);
    return NextResponse.json({
      application: app,
      candidate,
      posting: { id: posting.id, title: posting.title, stages: posting.stages, scorecard_criteria: posting.scorecard_criteria, booking_type_id: posting.booking_type_id },
      timeline,
      interviews,
      scorecards,
      offers,
      files,
      access: { can_manage: access.canManage, can_view_team: s.scope.can("team", false), on_panel: access.onPanel, user_id: s.scope.userId },
    });
  } catch (err) {
    return hrError(err, "recruiting.application.GET");
  }
}
