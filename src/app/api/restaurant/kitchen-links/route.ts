import { recordAudit } from "@/lib/audit";
import { createKitchenLink, KitchenLinkSchema, listKitchenLinks } from "@/lib/restaurant/setup";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = staffRoute("kitchen_links", "view", async (_req, scope) => ok({ links: await listKitchenLinks(scope.dataId) }));

/** POST — a new kitchen screen; the link is shown once. */
export const POST = staffRoute("kitchen_links.create", "setup", async (req, scope) => {
  const body = await parseBody(req, KitchenLinkSchema, 8_000);
  if (!body.ok) return body.res;
  const { link, url } = await createKitchenLink(scope.dataId, body.data, scope.userId);
  await recordAudit(scope, { action: "restaurant.kitchen_link.created", entity: "rest_kitchen_link", entityId: link.id, after: { name: link.name, has_pin: link.has_pin }, req });
  return ok({ link, url }, 201);
});
