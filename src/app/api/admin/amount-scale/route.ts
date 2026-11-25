import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { requireScope, scopeErrorResponse, type Scope } from "@/lib/auth/scope";
import { convertLegacyScale, planLegacyScale, SCALE_MODULES } from "@/lib/money/legacy-scale";
import { rateLimitAsync, readCappedText } from "@/lib/request-limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Module = z.enum(SCALE_MODULES);
const Body = z.object({ module: Module.optional(), limit: z.number().int().min(1).max(1000).optional() }).strict();

async function ownerScope(): Promise<Scope | NextResponse> {
  const scope = await requireScope({ area: "settings", edit: true });
  if (scope.role !== "owner") return NextResponse.json({ error: "forbidden", detail: "Only the workspace owner can convert stored amounts." }, { status: 403 });
  const rl = await rateLimitAsync(`amount-scale:${scope.dataId}`, 60, 60_000);
  return rl.allowed ? scope : NextResponse.json({ error: "rate_limited" }, { status: 429, headers: { "Retry-After": "60" } });
}

function fail(err: unknown): NextResponse {
  const scoped = scopeErrorResponse(err);
  if (scoped) return scoped;
  console.error("[admin.amount-scale]", err);
  return NextResponse.json({ error: "internal_error" }, { status: 500 });
}

/** GET ?module= — dry run: how many fundraising / recruiting / spend amounts would change, with samples. Writes nothing. */
export async function GET(req: NextRequest) {
  try {
    const scope = await ownerScope();
    if (scope instanceof NextResponse) return scope;
    const m = Module.optional().safeParse(req.nextUrl.searchParams.get("module") ?? undefined);
    if (!m.success) return NextResponse.json({ error: "invalid_query", modules: SCALE_MODULES }, { status: 400 });
    return NextResponse.json({ plan: await planLegacyScale(scope.dataId, { module: m.data }) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return fail(err);
  }
}

/** POST { module?, limit? } — convert the next rows; call again until `done`. Safe to repeat. */
export async function POST(req: NextRequest) {
  try {
    const scope = await ownerScope();
    if (scope instanceof NextResponse) return scope;
    const raw = await readCappedText(req, 2_000);
    if (raw === null) return NextResponse.json({ error: "payload_too_large" }, { status: 413 });
    let json: unknown = {};
    try {
      json = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return NextResponse.json({ error: "invalid_json" }, { status: 400 });
    }
    const body = Body.safeParse(json);
    if (!body.success) return NextResponse.json({ error: "invalid_body", detail: body.error.flatten() }, { status: 400 });
    const result = await convertLegacyScale(scope.dataId, { module: body.data.module, limit: body.data.limit });
    if (result.converted > 0) await recordAudit({ dataId: scope.dataId, userId: scope.userId }, { action: "settings.amount_scale.converted", entity: "workspace", entityId: scope.orgId, after: { module: body.data.module ?? "all", converted: result.converted }, req });
    return NextResponse.json({ result });
  } catch (err) {
    return fail(err);
  }
}
