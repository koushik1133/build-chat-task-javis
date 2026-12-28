import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { propertyErrorResponse } from "@/lib/property/http";
import { addFeed, listFeeds } from "@/lib/property/ics";
import { FeedInput } from "@/lib/property/pure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Imported calendars. */
export async function GET(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    return NextResponse.json({ feeds: await listFeeds(scope.dataId, req.nextUrl.searchParams.get("unit_id")) });
  } catch (err) {
    return propertyErrorResponse(err, "property.feeds.GET");
  }
}

/** Import a calendar from another booking site. Private and internal addresses are refused. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, FeedInput);
    if (!body.ok) return body.res;
    const feed = await addFeed(scope.dataId, body.data);
    await recordAudit(scope, { action: "property_feed.add", entity: "prop_unit", entityId: feed.unit_id, after: { host: feed.host }, req });
    return NextResponse.json({ feed }, { status: 201 });
  } catch (err) {
    return propertyErrorResponse(err, "property.feeds.POST");
  }
}
