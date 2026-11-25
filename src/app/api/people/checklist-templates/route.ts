import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, readJson } from "@/lib/recruiting/http";
import { createTemplate, listTemplates, TemplateInputSchema } from "@/lib/people/checklists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const s = await hrScope({ edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ templates: await listTemplates(s.scope.dataId) });
  } catch (err) {
    return hrError(err, "people.templates.GET");
  }
}

export async function POST(req: NextRequest) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, TemplateInputSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ template: await createTemplate(s.scope.dataId, body.data, s.scope.userId) }, { status: 201 });
  } catch (err) {
    return hrError(err, "people.templates.POST");
  }
}
