import { NextResponse, type NextRequest } from "next/server";
import { requireScope } from "@/lib/auth/scope";
import { parseBody } from "@/lib/money/http";
import { recordAudit } from "@/lib/audit";
import { fundErrorResponse } from "@/lib/fundraising/http";
import { receiptLegalText } from "@/lib/fundraising/pure";
import { SettingsInputSchema, getFundSettings, saveFundSettings } from "@/lib/fundraising/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/fundraising/settings — settings plus the receipt wording they produce. */
export async function GET() {
  try {
    const scope = await requireScope({ area: "billing", edit: false });
    const settings = await getFundSettings(scope.dataId);
    return NextResponse.json({ settings, legal_preview: receiptLegalText({ country: settings.receipt_country, legal_name: settings.legal_name ?? "Your organisation", registration_number: settings.registration_number, tax_id: settings.tax_id, registration_valid_until: settings.registration_valid_until, hmrc_charity_ref: settings.hmrc_charity_ref, legal_text: settings.legal_text }) });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.settings.GET");
  }
}

/** PUT /api/fundraising/settings */
export async function PUT(req: NextRequest) {
  try {
    const scope = await requireScope({ area: "billing", edit: true });
    const body = await parseBody(req, SettingsInputSchema, 32_000);
    if (!body.ok) return body.res;
    const before = await getFundSettings(scope.dataId);
    const settings = await saveFundSettings(scope.dataId, body.data);
    await recordAudit(scope, { action: "fund_settings.update", entity: "fund_settings", entityId: scope.dataId, before: { receipt_country: before.receipt_country, gift_aid_enabled: before.gift_aid_enabled, fee_pct_bp: before.fee_pct_bp }, after: { receipt_country: settings.receipt_country, gift_aid_enabled: settings.gift_aid_enabled, fee_pct_bp: settings.fee_pct_bp }, req });
    return NextResponse.json({ settings });
  } catch (err) {
    return fundErrorResponse(err, "fundraising.settings.PUT");
  }
}
