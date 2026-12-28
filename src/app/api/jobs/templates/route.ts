import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { schedulingError } from "@/lib/scheduling/http";
import { TemplateSchema, createTemplate, listTemplates } from "@/lib/scheduling/jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/jobs/templates — checklist templates. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "calendar", edit: false });
    return NextResponse.json({ templates: await listTemplates(scope.dataId) });
  } catch (err) {
    return schedulingError(err, "jobs.templates.GET");
  }
}

/** POST /api/jobs/templates — { name, items: [{ label, required? }] } */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "calendar", edit: true });
    const body = await parseBody(req, TemplateSchema);
    if (!body.ok) return body.res;
    return NextResponse.json({ template: await createTemplate(scope.dataId, body.data) }, { status: 201 });
  } catch (err) {
    return schedulingError(err, "jobs.templates.POST");
  }
}
