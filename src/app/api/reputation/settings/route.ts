import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { reputationError } from "@/lib/reputation/errors";
import { SettingsSchema, getSettings, saveSettings } from "@/lib/reputation/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const scope = await requireScope({ area: "crm", edit: false });
    return NextResponse.json({ settings: await getSettings(scope.dataId), org_slug: scope.orgSlug });
  } catch (err) {
    return reputationError(err, "reputation.settings.GET");
  }
}

export async function PUT(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "crm", edit: true });
    const body = await parseBody(req, SettingsSchema);
    if (!body.ok) return body.res;
    const settings = await saveSettings(scope.dataId, body.data);
    await recordAudit(scope, { action: "reputation.settings", entity: "reputation_settings", entityId: scope.dataId, after: body.data, req });
    return NextResponse.json({ settings });
  } catch (err) {
    return reputationError(err, "reputation.settings.PUT");
  }
}
