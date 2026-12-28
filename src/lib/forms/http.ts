import { NextResponse } from "next/server";
import { AttachmentError } from "@/lib/attachments/store";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { FormError } from "./errors";
import { getPublishedForm } from "./store";
import type { FormDTO } from "./types";

/** Public form routes: resolve org + published form, or the same 404 for everything that does not exist. */

export const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function publicForm(params: { org: string; slug: string }): Promise<{ org: { dataId: string; name: string; slug: string }; form: FormDTO } | null> {
  const org = await resolveOrgBySlug(String(params.org).slice(0, 80));
  const form = org ? await getPublishedForm(org.dataId, String(params.slug)) : null;
  return org && form ? { org, form } : null;
}

export function formNotFound(): NextResponse {
  return NextResponse.json({ error: "not_found", detail: "This form is not available" }, { status: 404, headers: NO_STORE });
}

/** Visitors only ever see the messages written for them; anything else is logged and answered plainly. */
export function publicFormError(err: unknown, log: string): NextResponse {
  if (err instanceof FormError) return NextResponse.json({ error: err.status === 404 ? "not_found" : err.status === 409 ? "conflict" : "invalid_body", detail: err.message, ...(err.details ?? {}) }, { status: err.status, headers: NO_STORE });
  if (err instanceof AttachmentError) return NextResponse.json({ error: err.status === 413 ? "payload_too_large" : "invalid_file", detail: err.message }, { status: err.status, headers: NO_STORE });
  console.error(`[${log}]`, err);
  return NextResponse.json({ error: "internal_error" }, { status: 500, headers: NO_STORE });
}
