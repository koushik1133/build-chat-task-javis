import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope, paramId, readJson } from "@/lib/recruiting/http";
import { deleteTemplate, TemplatePatchSchema, updateTemplate } from "@/lib/people/checklists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  const body = await readJson(req, TemplatePatchSchema);
  if (!body.ok) return body.res;
  try {
    return NextResponse.json({ template: await updateTemplate(s.scope.dataId, await paramId(ctx), body.data, s.scope.userId) });
  } catch (err) {
    return hrError(err, "people.template.PATCH");
  }
}

export async function DELETE(_req: NextRequest, ctx: Ctx) {
  const s = await hrScope({ edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const ok = await deleteTemplate(s.scope.dataId, await paramId(ctx));
    return ok ? NextResponse.json({ deleted: true }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  } catch (err) {
    return hrError(err, "people.template.DELETE");
  }
}
