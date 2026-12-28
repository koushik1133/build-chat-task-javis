import { NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/lib/money/http";
import { LedgerError, isYmd, toYmd } from "./types";

/** Ledger domain errors → their HTTP status; everything else falls through to the shared billing mapper. */
export function ledgerErrorResponse(err: unknown, log: string): NextResponse {
  if (err instanceof LedgerError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
  return errorResponse(err, log);
}

/** Period close / reopen and bookkeeping on/off are owner/admin decisions. */
export function requireOwnerAdmin(role: string): NextResponse | null {
  return role === "owner" || role === "admin" ? null : NextResponse.json({ error: "forbidden", detail: "Only an owner or admin can do this" }, { status: 403 });
}

export function ymdParam(req: NextRequest, name: string, fallback: string): string {
  const v = req.nextUrl.searchParams.get(name);
  return v && isYmd(v) ? v : fallback;
}

export function today(): string {
  return toYmd(new Date());
}

export function monthStart(ymd: string): string {
  return `${ymd.slice(0, 7)}-01`;
}

export function formatParam(req: NextRequest): "json" | "csv" | "pdf" {
  const f = req.nextUrl.searchParams.get("format");
  return f === "csv" || f === "pdf" ? f : "json";
}
