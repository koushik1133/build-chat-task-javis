import { NextResponse } from "next/server";
import { z } from "zod";
import { isConcurrencyConflict, isUndefinedColumn, queryOne, withRetry } from "@/lib/dsql";
import { enrichLead } from "@/lib/lead-enrichment";
import { emitEvent } from "@/lib/events/bus";
import { notifyNewEnquiry } from "@/lib/leads/notify";
import { readCappedText, sanitiseLeadPayload, rateLimitAsync, clientIp } from "@/lib/request-limits";
import { corsHeadersFor, corsPreflight, siteAllowedOrigins } from "@/lib/cors";
import { escapeHtml, publicSiteHeaders } from "@/lib/studio/safety";
import { parseStoredSpec } from "@/lib/studio/spec";
import { siteOrigin } from "@/lib/studio/store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ siteId: string }> };

const HOUR = 60 * 60 * 1000;

async function corsFor(siteId: string) {
  const allowedOrigins = z.guid().safeParse(siteId).success ? await siteAllowedOrigins(siteId) : [];
  return { allowedOrigins };
}

export async function OPTIONS(req: Request, { params }: Ctx) {
  const { siteId } = await params;
  return corsPreflight(req, await corsFor(siteId));
}

/**
 * Run the first statement this database can take. An enquiry must be kept even when the database has not been upgraded
 * to this version yet, so the later ones name fewer columns.
 */
async function firstThatFits<T extends Record<string, unknown>>(statements: Array<[sql: string, params: unknown[]]>): Promise<T | null> {
  for (const [i, [sql, params]] of statements.entries()) {
    const run = () => queryOne<T>(sql, params);
    try {
      return await run().catch((err) => {
        // Refused because the row or the table changed at that moment, as happens while an upgrade is running.
        if (!isConcurrencyConflict(err)) throw err;
        return withRetry(run);
      });
    } catch (err) {
      if (i === statements.length - 1 || !isUndefinedColumn(err)) throw err;
    }
  }
  return null;
}

/** The page a visitor lands on after sending a plain HTML form. No script, and nothing from the request is echoed. */
function resultPage(req: Request, status: number, title: string, message: string, back?: string | null) {
  const origin = siteOrigin(req.url);
  const link = back ? `<p><a href="${escapeHtml(`${origin}/w/${back}`)}">Back to the site</a></p>` : "<p>Use your browser's back button to return to the site.</p>";
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${escapeHtml(title)}</title><style>body{font:17px/1.55 system-ui,sans-serif;background:#f7f7f5;color:#181818;margin:0;padding:18vh 1.5rem}main{max-width:28rem;margin:auto;background:#fff;border:1px solid #e3e3df;border-radius:12px;padding:2rem}h1{font-size:1.4rem;margin:0 0 .6rem}a{color:#1d4ed8}</style></head><body><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>${link}</main></body></html>`,
    { status, headers: publicSiteHeaders(origin, { scripts: false }) },
  );
}

/**
 * Public lead-capture endpoint: the contact form on a site. Takes a plain form post (our published pages, which run no
 * script) or JSON (older pages and custom code). Stores the fields as JSON text in site_leads.
 */
export async function POST(req: Request, { params }: Ctx) {
  const { siteId } = await params;
  const isForm = (req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded");
  const corsHeaders = corsHeadersFor(req, await corsFor(siteId));
  const fail = (status: number, error: string, shown: string) =>
    isForm ? resultPage(req, status, "Your message was not sent", shown) : NextResponse.json({ error }, { status, headers: corsHeaders });

  try {
    if (!z.guid().safeParse(siteId).success) {
      return fail(400, "Invalid site ID format", "This form is not set up correctly.");
    }

    // Anyone can call this, so it is bounded per visitor and per site.
    const ip = await rateLimitAsync(`leads:ip:${clientIp(req)}`, 30, HOUR);
    if (!ip.allowed || !(await rateLimitAsync(`leads:site:${siteId}`, 600, HOUR)).allowed) {
      return fail(429, "Too many requests", "Too many messages have been sent. Please try again later.");
    }

    const raw = await readCappedText(req);
    if (raw === null) return fail(413, "Payload too large", "That message is too long.");

    let parsed: unknown;
    let trapped = false;
    if (isForm) {
      const fields = new URLSearchParams(raw);
      // A field people never see. Only programs that fill in everything put something here.
      trapped = Boolean(fields.get("website"));
      fields.delete("website");
      parsed = Object.fromEntries([...fields].filter(([, v]) => v.trim()));
    } else {
      try {
        parsed = JSON.parse(raw);
      } catch {
        return fail(400, "Invalid JSON", "That message could not be read.");
      }
    }

    const data = sanitiseLeadPayload(parsed);
    if (!data || !Object.keys(data).length) return fail(400, "Invalid payload", "The form was empty. Go back and fill it in.");

    // Application-layer integrity check — verify site exists
    const site = await firstThatFits<{ user_id: string; spec?: string | null; published_slug?: string | null }>([
      ["SELECT user_id, spec, published_slug FROM sites WHERE id = $1 AND deleted_at IS NULL", [siteId]],
      ["SELECT user_id FROM sites WHERE id = $1 AND deleted_at IS NULL", [siteId]],
      ["SELECT user_id FROM sites WHERE id = $1", [siteId]],
    ]);
    if (!site) return fail(404, "Site not found", "This form is no longer in use.");

    const thanks = () =>
      isForm
        ? resultPage(req, 200, "Message sent", parseStoredSpec(site.spec)?.form.successMessage ?? "Thank you. We have your message and will reply soon.", site.published_slug)
        : NextResponse.json({ success: true }, { status: 200, headers: corsHeaders });
    // Say thank you to a program too, so it has no reason to try something else.
    if (trapped) return thanks();

    // data is stored as TEXT in DSQL (JSON.stringify)
    const stored = JSON.stringify(data);
    const result = await firstThatFits<{ id: string }>([
      ["INSERT INTO site_leads (site_id, user_id, data, status) VALUES ($1, $2, $3, 'new') RETURNING id", [siteId, site.user_id, stored]],
      ["INSERT INTO site_leads (site_id, user_id, data) VALUES ($1, $2, $3) RETURNING id", [siteId, site.user_id, stored]],
      // The upgrade fills in the owner of these from the site.
      ["INSERT INTO site_leads (site_id, data) VALUES ($1, $2) RETURNING id", [siteId, stored]],
    ]);

    if (result?.id) {
      void emitEvent(site.user_id, { type: "lead.captured", entity: "site_lead", entityId: result.id, data: { siteId } });
      await notifyNewEnquiry(site.user_id, { id: result.id, data });
    }

    // Auto-enrich in-process (fire-and-forget). The lead is always stored;
    // only the LLM enrichment is throttled per site.
    if (result?.id && (await rateLimitAsync(`enrich:${siteId}`, 20, HOUR)).allowed) {
      void enrichLead(result.id, site.user_id).catch((err) =>
        console.error("Auto-enrichment failed:", err)
      );
    }

    return thanks();
  } catch (err) {
    console.error("Widget Lead POST error:", err);
    return fail(400, "Bad request", "Something went wrong. Please try again.");
  }
}
