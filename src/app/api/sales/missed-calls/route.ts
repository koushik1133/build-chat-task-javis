import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { parseBody } from "@/lib/money/http";
import { loadTwilioCreds, twilioConfigured } from "@/lib/messaging/twilio";
import { salesError, salesScope } from "@/lib/sales/http";
import { listMissedCalls } from "@/lib/sales/missed-call";
import { getMissedCallSettings, saveMissedCallSettings } from "@/lib/sales/settings";
import { MissedCallSettingsSchema } from "@/lib/sales/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const s = await salesScope(false, "messaging");
  if (!s.ok) return s.res;
  try {
    const [settings, calls, creds] = await Promise.all([getMissedCallSettings(s.scope.dataId), listMissedCalls(s.scope.dataId), loadTwilioCreds(s.scope.dataId)]);
    return NextResponse.json({ settings, calls, connected: twilioConfigured(creds) });
  } catch (err) {
    return salesError(err, "sales.missed_calls.GET");
  }
}

export async function PUT(req: NextRequest) {
  const s = await salesScope(true, "messaging");
  if (!s.ok) return s.res;
  const body = await parseBody(req, MissedCallSettingsSchema);
  if (!body.ok) return body.res;
  try {
    const settings = await saveMissedCallSettings(s.scope.dataId, body.data);
    void recordAudit(s.scope, { action: "missed_call.settings", entity: "sales_settings", entityId: "missed_call", after: { enabled: settings.enabled }, req });
    return NextResponse.json({ settings });
  } catch (err) {
    return salesError(err, "sales.missed_calls.PUT");
  }
}
