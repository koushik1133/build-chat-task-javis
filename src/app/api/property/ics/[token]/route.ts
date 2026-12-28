import { NextResponse, type NextRequest } from "next/server";
import { propertyRateLimit } from "@/lib/property/http";
import { exportIcs } from "@/lib/property/ics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/ics/:token: a unit's taken dates for other booking sites. Dates only, never names. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  const limited = await propertyRateLimit(req, "ics", 60);
  if (limited) return limited;
  const { token } = await ctx.params;
  const out = await exportIcs(token.replace(/\.ics$/, "")).catch((err: unknown) => {
    console.error("[property.ics]", err);
    return null;
  });
  if (!out) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return new Response(out.body, { headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "private, max-age=300", "X-Robots-Tag": "noindex" } });
}
