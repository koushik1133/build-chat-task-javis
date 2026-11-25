import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { createForm, listForms } from "@/lib/forms/store";
import { FormInputSchema } from "@/lib/forms/types";
import { parseBody } from "@/lib/money/http";
import { salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    return NextResponse.json({ forms: await listForms(s.scope.dataId), org_slug: s.scope.orgSlug });
  } catch (err) {
    return salesError(err, "forms.GET");
  }
}

export async function POST(req: NextRequest) {
  const s = await salesScope(true);
  if (!s.ok) return s.res;
  const body = await parseBody(req, FormInputSchema, 128_000);
  if (!body.ok) return body.res;
  try {
    const form = await createForm(s.scope.dataId, body.data, s.scope.userId);
    void recordAudit(s.scope, { action: "form.create", entity: "form", entityId: form.id, after: { name: form.name, slug: form.slug, status: form.status }, req });
    return NextResponse.json({ form }, { status: 201 });
  } catch (err) {
    return salesError(err, "forms.POST");
  }
}
