import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";
import { getEnrollment } from "@/lib/learning/enrollments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getCourseEnrollment, async ({ principal, params }) => ({ data: mustFind(await getEnrollment(principal.dataId, params.id), "Enrolment") }));
