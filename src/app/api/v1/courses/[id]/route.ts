import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getCourse } from "@/lib/learning/courses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getCourse, async ({ principal, params }) => ({ data: mustFind(await getCourse(principal.dataId, params.id), "Course") }));
