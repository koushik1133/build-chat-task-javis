import { NextRequest } from "next/server";
import { loadPublicConfig } from "@/lib/webchat/public-config";
import { clientIp, enforceLimits, isUuid, jsonWith, widgetCors, widgetPreflight } from "@/lib/webchat/http";
import { withRequestContext } from "@/lib/log/context";
import { toLocale } from "@/lib/i18n/core";
import { getOrgSettings } from "@/lib/org-settings";
import { widgetStrings } from "@/lib/i18n/widget";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ siteId: string }> };

export async function OPTIONS(req: NextRequest, { params }: Ctx) {
  return widgetPreflight(req, (await params).siteId);
}

/**
 * GET /api/widget/config/[siteId] — public merged widget config (branding, modes, consent text, booking types)
 * plus `locale`, `dir` and `strings` (English → localized UI text). Locale: `?lang=` (the embed's `data-lang`)
 * → org default locale → en. Accept-Language is deliberately ignored so the response stays cacheable per URL.
 */
async function getHandler(req: NextRequest, { params }: Ctx) {
  const { siteId } = await params;
  const cors = await widgetCors(req, siteId);
  try {
    if (!isUuid(siteId)) return jsonWith(cors, { error: "not_found" }, 404);
    const limited = await enforceLimits(cors, [{ key: `widget:config:${clientIp(req)}`, limit: 120, windowMs: 60_000 }]);
    if (limited) return limited;
    const loaded = await loadPublicConfig(siteId);
    if (!loaded) return jsonWith(cors, { error: "not_found" }, 404);
    const settings = await getOrgSettings(loaded.site.user_id).catch(() => null);
    const locale = toLocale(req.nextUrl.searchParams.get("lang")) ?? settings?.locale ?? "en";
    return jsonWith(cors, { ...loaded.config, ...widgetStrings(locale) }, 200, { "Cache-Control": "public, max-age=60, s-maxage=60" });
  } catch (err) {
    console.error("[widget] config failed:", err);
    return jsonWith(cors, { error: "internal" }, 500);
  }
}

export const GET = withRequestContext(getHandler);
