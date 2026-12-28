import { NextResponse, type NextRequest } from "next/server";
import type { z } from "zod";
import type { User } from "@supabase/supabase-js";
import { ScopeError, infraErrorResponse, scopeErrorResponse } from "@/lib/auth/scope";
import { rateLimitAsync, readCappedText } from "@/lib/request-limits";
import { requireUser, type SessionSecurity } from "@/lib/supabase/server";
import { AdminKeyError } from "./admin-auth";
import { stepUpErrorResponse } from "./step-up";
import { AccountError } from "./two-step";

export interface AccountContext { user: User; security: SessionSecurity }

/** The signed-in person (not a workspace). `pending` also admits a session that still owes its second step. */
export async function requireAccount(opts: { pending?: boolean } = {}): Promise<AccountContext> {
  const { user, security } = await requireUser({ allowPendingTwoStep: opts.pending === true });
  return { user, security };
}

export async function readBody<T>(req: NextRequest, schema: z.ZodType<T>): Promise<T> {
  const text = await readCappedText(req, 4_096);
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = null;
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw new AccountError("invalid", 400, parsed.error.issues[0]?.message ?? "Invalid request.");
  return parsed.data;
}

export async function limit(key: string, max: number, windowMs: number): Promise<void> {
  if (!(await rateLimitAsync(`account:${key}`, max, windowMs)).allowed) throw new AccountError("rate_limited", 429, "Too many requests. Try again later.");
}

export function accountErrorResponse(err: unknown, log: string): NextResponse {
  const known = stepUpErrorResponse(err) ?? scopeErrorResponse(err);
  if (known) return known;
  if (err instanceof AccountError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
  if (err instanceof AdminKeyError) return NextResponse.json({ error: "admin_key_unusable", detail: err.message }, { status: 503 });
  if (err instanceof Error && err.name === "DbError") return infraErrorResponse(err);
  if (err instanceof ScopeError) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  console.error(`[${log}]`, err);
  return NextResponse.json({ error: "server_error", detail: "Something went wrong. Please try again." }, { status: 500 });
}
