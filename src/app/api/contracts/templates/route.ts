import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { createContractTemplate, listContractTemplates } from "@/lib/contracts/clauses";
import { contractErrorResponse } from "@/lib/contracts/http";
import { ContractTemplateCreateSchema } from "@/lib/contracts/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    return NextResponse.json({ templates: await listContractTemplates(scope.dataId) });
  } catch (err) {
    return contractErrorResponse(err, "contracts.templates.GET");
  }
}

/** POST — a contract template: ordered clause ids + optional document-template preamble + merge fields. */
export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, ContractTemplateCreateSchema, 128_000);
    if (!body.ok) return body.res;
    return NextResponse.json({ template: await createContractTemplate(scope.dataId, body.data, scope.userId) }, { status: 201 });
  } catch (err) {
    return contractErrorResponse(err, "contracts.templates.POST");
  }
}
