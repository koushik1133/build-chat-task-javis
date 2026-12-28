import { after, NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { queryOne } from "@/lib/dsql";
import { rateLimitAsync } from "@/lib/request-limits";
import { clientIp } from "@/lib/portal-auth";
import { resolveOrgBySlug } from "@/lib/calendar/booking";
import { enqueueNotification, type EnqueueInput } from "@/lib/notifications/outbox";
import { sendNow } from "@/lib/notifications/immediate";
import { emailIsLive } from "@/lib/notifications/status";
import { appOrigin, issueShareToken } from "@/lib/share-tokens";
import { recipientI18n } from "@/lib/money/email-locale";
import { renderEmail } from "@/lib/i18n/email";

export const runtime = "nodejs";

const Body = z.object({ org: z.string().trim().min(1).max(100), email: z.string().trim().toLowerCase().email().max(320) }).strict();

const GENERIC = { ok: true, message: "If we have a record for that email, a portal link is on its way. If nothing arrives in a few minutes, try again or contact the business." };
/** Said to everyone, whoever they are, when this deployment cannot send email at all. */
const UNAVAILABLE = { error: "email_unavailable", message: "We cannot send email right now. Please contact the business for your link." };
/** Every response takes at least this long, so a hit is indistinguishable from a miss. */
const MIN_MS = 350;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendLink(orgSlug: string, email: string): Promise<void> {
  const org = await resolveOrgBySlug(orgSlug);
  if (!org) return;
  const contact = await queryOne<{ id: string; full_name: string }>(
    `SELECT id, full_name FROM crm_contacts WHERE user_id = $1 AND lower(email) = $2 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`,
    [org.dataId, email]
  ).catch(() => null);
  if (!contact) return;
  // Per-address cap regardless of caller IP: a victim's inbox cannot be flooded.
  if (!(await rateLimitAsync(`portal-link-addr:${org.dataId}:${email}`, 3, 3_600_000)).allowed) return;
  const link = await issueShareToken(org.dataId, "portal", contact.id, 7);
  const { locale } = await recipientI18n(org.dataId, { contactId: contact.id });
  const mail = renderEmail("portalMagicLink", locale, { org: org.name, name: contact.full_name, url: `${appOrigin()}/p/c/${link.token}` });
  const message: EnqueueInput = {
    channel: "email",
    recipient: email,
    subject: mail.subject,
    body: mail.body,
    data: { kind: "portal.link", category: "customers", transactional: true, contactId: contact.id, locale },
  };
  // The link lasts a week, so when the provider refuses it now the worker tries again.
  if (!(await sendNow(org.dataId, message))) await enqueueNotification(org.dataId, message);
}

/** Look up and send once the answer has gone out, so how long it takes says nothing about whether we know the address. */
async function afterResponse(work: () => Promise<void>): Promise<void> {
  const run = () => work().catch((err) => console.error("[portal] request-link failed:", err instanceof Error ? err.message : err));
  try {
    after(run);
  } catch {
    await run(); // no request scope (tests, scripts)
  }
}

/** POST /api/p/portal/request-link { org, email } — the same answer for every address (no enumeration). */
export async function POST(req: NextRequest) {
  const started = Date.now();
  const finish = async (status: number, body: Record<string, unknown>) => {
    const wait = MIN_MS - (Date.now() - started);
    if (wait > 0) await sleep(wait);
    return NextResponse.json(body, { status });
  };
  try {
    const ip = clientIp(req);
    if (!(await rateLimitAsync(`portal-link:${ip}`, 10, 600_000)).allowed) return finish(429, { error: "rate_limited" });
    if (!emailIsLive() && process.env.NODE_ENV === "production") return finish(503, UNAVAILABLE);
    const parsed = Body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return finish(202, GENERIC); // malformed input is indistinguishable too
    if (!(await rateLimitAsync(`portal-link-ip-email:${ip}:${parsed.data.email}`, 3, 600_000)).allowed) return finish(202, GENERIC);
    const { org, email } = parsed.data;
    await afterResponse(() => sendLink(org, email));
    return finish(202, GENERIC);
  } catch (err) {
    console.error("[portal] request-link error:", err);
    return finish(202, GENERIC);
  }
}
