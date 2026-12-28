import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/money/http";
import { planLimitResponse } from "@/lib/plans/http";
import { BookingConflictError, BookingPolicyError, BookingValidationError } from "@/lib/calendar/booking";
import { BookingInvoiceError } from "@/lib/calendar/booking-invoice";
import { JobBillingSettingsError } from "@/lib/money/job-invoice";
import { SchedulingConfigError } from "./availability";
import { ClassError } from "./classes";
import { JobError } from "./jobs";
import { PackError } from "./packs";
import { ResourceError } from "./resources";
import { SeriesError } from "./series";

/** Error mapping shared by the scheduling and jobs routes: domain errors keep their status. */
export function schedulingError(err: unknown, log: string): NextResponse {
  if (err instanceof JobError) return NextResponse.json({ error: err.code, detail: err.message, ...(err.detail ? { conflicts: err.detail } : {}) }, { status: err.status });
  if (err instanceof BookingInvoiceError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
  if (err instanceof JobBillingSettingsError) return NextResponse.json({ error: "bad_request", detail: err.message }, { status: 400 });
  if (err instanceof ClassError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
  if (err instanceof PackError || err instanceof ResourceError || err instanceof SeriesError || err instanceof SchedulingConfigError) {
    return NextResponse.json({ error: err.status === 404 ? "not_found" : "bad_request", detail: err.message }, { status: err.status });
  }
  if (err instanceof BookingConflictError) return NextResponse.json({ error: "conflict", detail: err.message }, { status: 409 });
  if (err instanceof BookingPolicyError) return NextResponse.json({ error: "policy", detail: err.message }, { status: 403 });
  if (err instanceof BookingValidationError) return NextResponse.json({ error: "bad_request", detail: err.message }, { status: 400 });
  return planLimitResponse(err) ?? errorResponse(err, log);
}

export const NO_STORE = { "Cache-Control": "no-store, max-age=0" } as const;

/** Opaque keyset cursor for the row after which the next page starts (`rows` fetched with limit + 1). */
export function nextCursor(rows: ReadonlyArray<{ created_at: string; id: string }>, limit: number): string | null {
  if (rows.length <= limit) return null;
  const last = rows[limit - 1];
  return Buffer.from(`${new Date(last.created_at).toISOString()}|${last.id}`).toString("base64url");
}
