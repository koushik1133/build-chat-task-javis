import { NextResponse } from "next/server";
import { ApiError } from "@/lib/public-api/envelope";
import { requestHash, withIdempotency } from "@/lib/public-api/idempotency";

/**
 * One-time keys for staff refunds. A refund dialog makes one key when it opens and sends it with every try, so a retry
 * after a lost answer gets the first result back and no second refund goes out. A try that moved no money frees the
 * key again, so the person can correct the form and retry. Kept in `api_idempotency` for 24 hours.
 */

export async function refundOnRequestKey(
  opts: {
    dataId: string;
    requestKey: string | undefined;
    /** What is being refunded, e.g. `invoice:<id>`. */
    target: string;
    /** The request without its key: the same key with something else in it is refused. */
    input: unknown;
    /** The route's own error mapper. */
    fail: (err: unknown) => NextResponse;
  },
  /** `sent` is to be called as soon as money has moved (or may have): from then on the key stays used, error or not. */
  run: (sent: () => void) => Promise<{ status: number; body: unknown }>
): Promise<NextResponse> {
  if (!opts.requestKey) {
    const out = await run(() => undefined);
    return NextResponse.json(out.body, { status: out.status });
  }
  let moved = false;
  try {
    const out = await withIdempotency(opts.dataId, `refund:${opts.target}:${opts.requestKey}`, requestHash("POST", opts.target, JSON.stringify(opts.input)), async () => {
      try {
        return { ...(await run(() => { moved = true; })), final: true };
      } catch (err) {
        if (!moved) throw err;
        const res = opts.fail(err);
        const body = (await res.json()) as { error?: string; detail?: unknown };
        // "Sent, not confirmed yet" already says what happened.
        if (body.error === "outcome_unknown") return { status: res.status, body, final: true };
        const why = res.status < 500 && typeof body.detail === "string" ? ` (${body.detail})` : "";
        return { status: 409, body: { error: "refund_needs_checking", detail: `Money was already refunded before something failed${why}. Check the payment before refunding again.` }, final: true };
      }
    });
    return NextResponse.json(out.body, { status: out.status, ...(out.replayed ? { headers: { "Idempotent-Replay": "true" } } : {}) });
  } catch (err) {
    if (err instanceof ApiError && err.code === "idempotency_mismatch") {
      return NextResponse.json({ error: "refund_key_used", detail: "A refund was already sent from this window. Close it and check the payment before refunding again." }, { status: 409 });
    }
    if (err instanceof ApiError && err.code === "idempotency_in_progress") {
      return NextResponse.json({ error: "refund_in_progress", detail: "This refund is still being processed. Wait a moment and try again. If this does not clear, check the payment before refunding again." }, { status: 409 });
    }
    throw err;
  }
}
