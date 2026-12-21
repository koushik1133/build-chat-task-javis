import { NextResponse } from "next/server";
import { EnrolmentError } from "./enrolments";
import { schedulingError } from "./http";

/** Error mapping for the enrolment routes: their own errors keep their status, the rest goes to the scheduling mapper. */
export function enrolError(err: unknown, log: string): NextResponse {
  if (err instanceof EnrolmentError) return NextResponse.json({ error: err.code, detail: err.message }, { status: err.status });
  return schedulingError(err, log);
}
