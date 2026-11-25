import { NextResponse } from "next/server";
import { queryOne } from "@/lib/dsql";
import { hrError, hrScope } from "@/lib/recruiting/http";
import { listMembers } from "@/lib/people/access";
import { listTemplates as listChecklistTemplates } from "@/lib/people/checklists";
import { listBookingTypes } from "@/lib/calendar/booking";
import { listTemplates as listDocumentTemplates } from "@/lib/documents/templates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/recruiting/meta — pickers for the posting form: members (panel), booking types, offer + onboarding templates, careers slug. */
export async function GET() {
  const s = await hrScope({ edit: false, bucket: "recruiting" });
  if (!s.ok) return s.res;
  try {
    const d = s.scope.dataId;
    const [members, bookingTypes, docTemplates, checklists, org] = await Promise.all([
      listMembers(d),
      listBookingTypes(d, { activeOnly: true }).catch(() => []),
      listDocumentTemplates(d).catch(() => []),
      listChecklistTemplates(d).catch(() => []),
      queryOne<{ slug: string | null }>(`SELECT slug FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`, [d]).catch(() => null),
    ]);
    return NextResponse.json({
      members: members.map((m) => ({ user_id: m.user_id, name: m.name, role: m.role })),
      booking_types: bookingTypes.map((t) => ({ id: t.id, name: t.name, duration_minutes: t.duration_minutes })),
      offer_templates: docTemplates.map((t) => ({ id: t.id, name: t.name })),
      checklist_templates: checklists.map((t) => ({ id: t.id, name: t.name, kind: t.kind })),
      careers_slug: org?.slug ?? null,
      can_manage: s.scope.can("team", true),
    });
  } catch (err) {
    return hrError(err, "recruiting.meta.GET");
  }
}
