import { NextResponse } from "next/server";
import { z } from "zod";
import { putPageView } from "@/lib/dynamodb";
import { clientIp, rateLimitAsync, readCappedText } from "@/lib/request-limits";
import { corsHeadersFor, corsPreflight, siteAllowedOrigins } from "@/lib/cors";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ siteId: string }> };

const HOUR = 60 * 60 * 1000;

async function corsFor(siteId: string) {
  const allowedOrigins = z.string().uuid().safeParse(siteId).success ? await siteAllowedOrigins(siteId) : [];
  return { allowedOrigins };
}

export async function OPTIONS(req: Request, { params }: Ctx) {
  const { siteId } = await params;
  return corsPreflight(req, await corsFor(siteId));
}

/**
 * Public analytics endpoint — called by the injected <script> in every
 * generated site.  No auth required; writes a page-view event to DynamoDB.
 *
 * DynamoDB is the ideal store for this workload:
 *   • High-throughput, append-only writes
 *   • Reads always scoped to a single siteId (partition key)
 *   • No relational queries needed
 */
export async function POST(req: Request, { params }: Ctx) {
  const { siteId } = await params;
  const corsHeaders = corsHeadersFor(req, await corsFor(siteId));
  try {

    if (!z.string().uuid().safeParse(siteId).success) {
      return NextResponse.json(
        { error: "Invalid site ID" },
        { status: 400, headers: corsHeaders }
      );
    }

    // Anyone can call this and every call is a stored write, so it is bounded per visitor and per site.
    const visitor = await rateLimitAsync(`view:ip:${clientIp(req)}:${siteId}`, 120, HOUR);
    if (!visitor.allowed || !(await rateLimitAsync(`view:site:${siteId}`, 5_000, HOUR)).allowed) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: corsHeaders });
    }

    const raw = await readCappedText(req, 4_096);
    if (raw === null) return NextResponse.json({ error: "Payload too large" }, { status: 413, headers: corsHeaders });
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      /* a visit with no readable body still counts, as the front page */
    }
    const sent = body && typeof body === "object" ? (body as { path?: unknown }).path : undefined;
    const path = typeof sent === "string" ? sent.slice(0, 300) : "/";
    const userAgent = (req.headers.get("user-agent") ?? "Unknown").slice(0, 300);

    await putPageView({
      evtId: crypto.randomUUID(),
      siteId,
      path,
      userAgent,
      createdAt: new Date().toISOString(),
    });

    return NextResponse.json({ success: true }, { status: 200, headers: corsHeaders });
  } catch (e) {
    console.error("[analytics] error:", e);
    return NextResponse.json(
      { error: "Bad request" },
      { status: 400, headers: corsHeaders }
    );
  }
}
