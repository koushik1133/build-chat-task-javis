import { putPageView } from "@/lib/dynamodb";
import { queryOne } from "@/lib/dsql";
import { clientIp, rateLimitAsync } from "@/lib/request-limits";
import { publicSiteHeaders, withStorageShim } from "@/lib/studio/safety";
import { SLUG_RE } from "@/lib/studio/spec";
import { needsScripts, siteOrigin } from "@/lib/studio/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A published site. The HTML may be old and free-form, so it is always served under a CSP sandbox
 * (`publicSiteHeaders`): the page gets an opaque origin and can reach neither cookies nor the signed-in API.
 * This route is left out of the app-wide headers in next.config.ts, so it sends everything it needs itself.
 */
function headers(origin: string, scripts: boolean): Record<string, string> {
  return {
    ...publicSiteHeaders(origin, { scripts }),
    "Cache-Control": "public, max-age=0, must-revalidate",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    ...(process.env.NODE_ENV === "production" ? { "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload" } : {}),
  };
}

const notFound = (origin: string) =>
  new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Page not found</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:20vh auto;padding:0 1.5rem"><h1>This page is not available</h1><p>Check the address, or ask the business for their current link.</p></body></html>',
    { status: 404, headers: headers(origin, false) },
  );

export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const origin = siteOrigin(req.url);
  if (!SLUG_RE.test(slug)) return notFound(origin);

  let site: { id: string; published_html: string | null } | null;
  try {
    site = await queryOne("SELECT id, published_html FROM sites WHERE published_slug = $1 AND deleted_at IS NULL", [slug]);
  } catch (err) {
    console.error("[w] read failed:", err);
    return new Response("This page could not be loaded. Try again in a moment.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  if (!site?.published_html) return notFound(origin);

  const html = site.published_html;
  const scripts = needsScripts(html);
  // Older pages count their own visits; counting here too would double them.
  if (!html.includes("/api/analytics/")) {
    // The page is always served; only the counting is limited, so reloading in a loop cannot fill the view log.
    void rateLimitAsync(`w:view:${clientIp(req)}:${site.id}`, 60, 60 * 60 * 1000)
      .then(({ allowed }) => (allowed ? putPageView({ evtId: crypto.randomUUID(), siteId: site.id, path: `/w/${slug}`, userAgent: (req.headers.get("user-agent") ?? "Unknown").slice(0, 300), createdAt: new Date().toISOString() }) : undefined))
      .catch((err) => console.warn("[w] view not counted:", err instanceof Error ? err.message : err));
  }
  return new Response(scripts ? withStorageShim(html) : html, { headers: headers(origin, scripts) });
}
