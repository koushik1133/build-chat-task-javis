import { recordAudit } from "@/lib/audit";
import { revokeKitchenLink } from "@/lib/restaurant/setup";
import { ok, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = staffRoute<{ id: string }>("kitchen_links.revoke", "setup", async (req, scope, { id }) => {
  const revoked = await revokeKitchenLink(scope.dataId, id);
  if (!revoked) return ok({ error: "not_found" }, 404);
  await recordAudit(scope, { action: "restaurant.kitchen_link.revoked", entity: "rest_kitchen_link", entityId: id, req });
  return ok({ revoked });
});
