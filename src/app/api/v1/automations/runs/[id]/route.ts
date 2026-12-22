import { ROUTES } from "@/lib/public-api/registry";
import { op, mustFind } from "@/lib/public-api/handler";
import { getRun, toPublicRunDTO } from "@/lib/automations/store";
import { hideBooksRuns } from "@/lib/automations/books-guard";
import { hasScope } from "@/lib/public-api/scopes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getAutomationRun, async ({ principal, params }) => {
  const run = toPublicRunDTO(mustFind(await getRun(principal.dataId, params.id), "Automation run"));
  return { data: hasScope(principal.scopes, "read:books") ? run : (await hideBooksRuns(principal.dataId, [run]))[0] };
});
