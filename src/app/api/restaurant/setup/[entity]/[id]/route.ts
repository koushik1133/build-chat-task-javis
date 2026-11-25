import { deleteEntity, entityDef, isEntity, updateEntity } from "@/lib/restaurant/setup";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { entity: string; id: string };

export const PATCH = staffRoute<P>("setup.update", "setup", async (req, scope, { entity, id }) => {
  if (!isEntity(entity)) return ok({ error: "not_found" }, 404);
  const body = await parseBody(req, entityDef(entity).patch);
  if (!body.ok) return body.res;
  return ok({ record: await updateEntity(scope.dataId, entity, id, body.data as Record<string, unknown>) });
});

export const DELETE = staffRoute<P>("setup.delete", "setup", async (_req, scope, { entity, id }) => {
  if (!isEntity(entity)) return ok({ error: "not_found" }, 404);
  return ok({ deleted: await deleteEntity(scope.dataId, entity, id) });
});
