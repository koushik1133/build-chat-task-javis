import { NextResponse } from "next/server";
import { NO_STORE } from "@/lib/pos/http";
import { PosError } from "@/lib/pos/registers";

/** Public answers carry a stable code and no internal detail. */
export function publicErrorCode(err: unknown): NextResponse | null {
  if (!(err instanceof PosError)) return null;
  const item = typeof err.detail?.item_id === "string" ? { item_id: err.detail.item_id } : {};
  return NextResponse.json({ error: err.code, ...item }, { status: err.status, headers: NO_STORE });
}
