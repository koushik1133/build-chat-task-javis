import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getForm, withoutSettings } from "@/lib/forms/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getForm, async ({ principal, params }) => ({ data: withoutSettings(mustFind(await getForm(principal.dataId, params.id), "Form")) }));
