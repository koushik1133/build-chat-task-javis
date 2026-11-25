import { NextResponse, type NextRequest } from "next/server";
import { propertyRateLimit } from "@/lib/property/http";
import { publicPhoto } from "@/lib/property/public";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/property/photo/:id: a published photo of a listed or bookable unit. Everything else is 404. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const limited = await propertyRateLimit(req, "photo", 300);
  if (limited) return limited;
  const { id } = await ctx.params;
  const photo = await publicPhoto(id).catch((err: unknown) => {
    console.error("[property.photo]", err);
    return null;
  });
  if (!photo) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (photo.url) return NextResponse.redirect(photo.url, { status: 302, headers: { "Cache-Control": "public, max-age=300" } });
  return new Response(new Uint8Array(photo.bytes ?? Buffer.alloc(0)), { headers: { "Content-Type": photo.contentType, "Cache-Control": "public, max-age=300", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline" } });
}
