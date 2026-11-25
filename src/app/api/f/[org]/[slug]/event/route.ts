import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { formNotFound, NO_STORE, publicForm, publicFormError } from "@/lib/forms/http";
import { bumpStat } from "@/lib/forms/store";
import { parseBody } from "@/lib/money/http";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ type: z.enum(["view", "start"]) }).strict();

/** POST /api/f/[org]/[slug]/event: count a view or a start, once per caller per half hour. */
export async function POST(req: NextRequest, ctx: { params: Promise<{ org: string; slug: string }> }) {
  const ip = clientIp(req);
  if (!(await rateLimitAsync(`form:event:${ip}`, 120, 60_000)).allowed) return NextResponse.json({ error: "rate_limited" }, { status: 429, headers: NO_STORE });
  const body = await parseBody(req, Body, 1_000);
  if (!body.ok) return body.res;
  try {
    const found = await publicForm(await ctx.params);
    if (!found) return formNotFound();
    const first = await rateLimitAsync(`form:${body.data.type}:${found.form.id}:${ip}`, 1, 30 * 60_000);
    if (first.allowed) await bumpStat(found.org.dataId, found.form.id, body.data.type === "view" ? "views" : "starts");
    return NextResponse.json({ ok: true }, { headers: NO_STORE });
  } catch (err) {
    return publicFormError(err, "form.event");
  }
}
