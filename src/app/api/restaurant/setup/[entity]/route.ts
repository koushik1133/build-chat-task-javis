import { createEntity, entityDef, isEntity, listEntity } from "@/lib/restaurant/setup";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { entity: string };

/** GET /api/restaurant/setup/{areas|tables|combos|stations|menus|sections|items|modifier-groups|happy-hours} */
export const GET = staffRoute<P>("setup", "view", async (_req, scope, { entity }) => (isEntity(entity) ? ok({ records: await listEntity(scope.dataId, entity) }) : ok({ error: "not_found" }, 404)));

export const POST = staffRoute<P>("setup.create", "setup", async (req, scope, { entity }) => {
  if (!isEntity(entity)) return ok({ error: "not_found" }, 404);
  const body = await parseBody(req, entityDef(entity).create);
  if (!body.ok) return body.res;
  return ok({ record: await createEntity(scope.dataId, entity, body.data as Record<string, unknown>) }, 201);
});
