import { getContext, updateSettings } from "@/lib/restaurant/db";
import { ok, parseBody, staffRoute } from "@/lib/restaurant/http";
import { SettingsPatchSchema } from "@/lib/restaurant/pure";
import { orgSlugFor } from "@/lib/memberships/plans";
import { listRegisters } from "@/lib/pos/registers";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET — settings, the till choices and the public address. */
export const GET = staffRoute("settings", "view", async (_req, scope) => {
  const [ctx, registers, slug] = await Promise.all([getContext(scope.dataId), listRegisters(scope.dataId), orgSlugFor(scope.dataId)]);
  return ok({ settings: ctx.settings, currency: ctx.currency, timezone: ctx.timezone, org_slug: slug, can_floor: scope.can("pos", true), can_setup: scope.can("billing", true), registers: registers.map((r) => ({ id: r.id, name: r.name, currency: r.currency, rounding: r.settings.rounding })) });
});

export const PATCH = staffRoute("settings.patch", "setup", async (req, scope) => {
  const body = await parseBody(req, SettingsPatchSchema);
  if (!body.ok) return body.res;
  const settings = await updateSettings(scope.dataId, body.data);
  await recordAudit(scope, { action: "restaurant.settings.updated", entity: "rest_settings", entityId: scope.dataId, after: { fields: Object.keys(body.data) }, req });
  return ok({ settings });
});
