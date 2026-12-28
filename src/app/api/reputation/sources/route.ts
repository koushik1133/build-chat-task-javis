import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { reputationError } from "@/lib/reputation/errors";
import { connectSimulated, createManualSource, listSources, reviewProvider } from "@/lib/reputation/sources";
import { isEncryptionConfigured } from "@/lib/secure-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    const google = reviewProvider("google");
    const reason = google?.unavailableReason() ?? (isEncryptionConfigured() ? null : "Set CREDENTIAL_ENCRYPTION_KEY so tokens can be stored encrypted.");
    return NextResponse.json({ sources: await listSources(scope.dataId), google: { configured: reason === null, reason } });
  } catch (err) {
    return reputationError(err, "reputation.sources.GET");
  }
}

const Body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("simulated") }).strict(),
  z.object({ kind: z.literal("manual"), name: z.string().trim().min(1).max(120), public_url: z.string().trim().max(500).nullable().optional() }).strict(),
]);

export async function POST(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, Body);
    if (!body.ok) return body.res;
    const source = body.data.kind === "simulated" ? await connectSimulated(scope.dataId) : await createManualSource(scope.dataId, body.data.name, body.data.public_url ?? null);
    await recordAudit(scope, { action: "review_source.create", entity: "review_source", entityId: source.id, after: { kind: source.kind, name: source.name }, req });
    return NextResponse.json({ source }, { status: 201 });
  } catch (err) {
    return reputationError(err, "reputation.sources.POST");
  }
}
