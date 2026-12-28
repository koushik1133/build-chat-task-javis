import { timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { runAutomationTick } from "@/lib/automations/tick";

export const runtime = "nodejs";
export const maxDuration = 60;

const BUDGET_MS = 50_000;

/** Automations only. /api/cron/agents runs the same pass, so calling this as well just makes them prompter. */
async function handleCron(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET not configured" }, { status: 503 });
  }

  const auth = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (auth.length !== want.length || !timingSafeEqual(auth, want)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const tickStart = Date.now();
  const result = await runAutomationTick(tickStart + BUDGET_MS);
  return NextResponse.json({ ok: true, ...result, tick_ms: Date.now() - tickStart, server_time: new Date().toISOString() });
}

export async function GET(req: Request) {
  try {
    return await handleCron(req);
  } catch (err) {
    console.error("[cron] unhandled:", err);
    return NextResponse.json(
      { error: "cron failed" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    return await handleCron(req);
  } catch (err) {
    console.error("[cron] unhandled:", err);
    return NextResponse.json(
      { error: "cron failed" },
      { status: 500 }
    );
  }
}
