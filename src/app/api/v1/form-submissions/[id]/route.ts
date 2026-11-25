import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getSubmission } from "@/lib/forms/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getFormSubmission, async ({ principal, params }) => ({ data: mustFind(await getSubmission(principal.dataId, params.id), "Form submission") }));
