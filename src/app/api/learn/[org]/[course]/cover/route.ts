import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { getAttachment, openAttachment } from "@/lib/attachments/store";
import { publicCoverAttachment, resolveLearnOrg } from "@/lib/learning/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ org: string; course: string }> };

/** GET — cover image of a published course (images only). */
export async function GET(req: NextRequest, ctx: Ctx) {
  if (!(await rateLimitAsync(`learn:cover:${clientIp(req)}`, 120, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  try {
    const { org: orgSlug, course } = await ctx.params;
    const org = await resolveLearnOrg(orgSlug);
    const id = org ? await publicCoverAttachment(org.dataId, course) : null;
    const a = org && id ? await getAttachment(org.dataId, id) : null;
    if (!org || !id || !a || !a.content_type.startsWith("image/")) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const opened = await openAttachment(org.dataId, id);
    if (!opened) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (opened.url) return NextResponse.redirect(opened.url, { status: 302, headers: { "Cache-Control": "public, max-age=300" } });
    return new Response(new Uint8Array(opened.bytes ?? Buffer.alloc(0)), { status: 200, headers: { "Content-Type": a.content_type, "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff" } });
  } catch (err) {
    console.error("[learn] cover failed:", err);
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
