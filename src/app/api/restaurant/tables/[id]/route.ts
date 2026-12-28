import { z } from "zod";
import { orgSlugFor } from "@/lib/memberships/plans";
import { encodeQr, qrToSvg } from "@/lib/qr/encode";
import { requireScope } from "@/lib/auth/scope";
import { issueTableLink } from "@/lib/restaurant/setup";
import { markClean } from "@/lib/restaurant/tables";
import { RestaurantError } from "@/lib/restaurant/db";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.discriminatedUnion("action", [z.object({ action: z.literal("clean") }).strict(), z.object({ action: z.literal("qr") }).strict()]);

/** POST — `clean` frees a table; `qr` makes a new ordering code (the old one stops working; needs setup rights). */
export const POST = staffRoute<{ id: string }>("tables", "floor", async (req, scope, { id }) => {
  const body = await parseBody(req, Body, 2_000);
  if (!body.ok) return body.res;
  if (body.data.action === "clean") {
    await markClean(scope.dataId, id);
    return ok({ id, status: "free" });
  }
  await requireScope({ area: "billing", edit: true });
  const slug = await orgSlugFor(scope.dataId);
  if (!slug) throw new RestaurantError(409, "no_address", "The workspace has no public address");
  const link = await issueTableLink(scope.dataId, id, slug);
  return ok({ url: link.url, svg: qrToSvg(encodeQr(link.url), { scale: 6, title: "Table ordering code" }) }, 201);
});
