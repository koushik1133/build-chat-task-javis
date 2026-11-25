/**
 * Who a customer-facing URL is addressed to (server only): the owning org, and
 * the recipient's contact or saved language when the link is personal. Layouts
 * use it so the page chrome (header, footer, switcher) is in the same language
 * as the page body. Read-only; any failure resolves to "nobody in particular".
 */
import { queryOne } from "@/lib/dsql";
import { resolvePublicDataId } from "@/lib/branding";
import { requestMemo } from "@/lib/request-cache";
import { getContactLanguageByEmail } from "./public-server";

export interface PublicRecipient {
  dataId: string | null;
  contactId: string | null;
  contactLanguage: string | null;
}

const NOBODY: PublicRecipient = { dataId: null, contactId: null, contactLanguage: null };

const DOC_KINDS = { q: "quote", i: "invoice", pay: "pay", sign: "sign", plan: "plan", credits: "credits" } as const;

async function orgBySlug(slug: string): Promise<PublicRecipient> {
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/i.test(slug)) return NOBODY;
  const row = await queryOne<{ owner_user_id: string }>(`SELECT owner_user_id FROM organizations WHERE lower(slug) = lower($1)`, [slug]);
  return { ...NOBODY, dataId: row?.owner_user_id ?? null };
}

async function load(pathname: string): Promise<PublicRecipient> {
  const [area, a, b] = pathname.split("?")[0].split("/").filter(Boolean).map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
  if (!area || !a) return NOBODY;
  switch (area) {
    case "p": {
      const kind = DOC_KINDS[a as keyof typeof DOC_KINDS];
      if (kind && b) return (await import("@/lib/billing/public-locale")).publicDocLocaleContext(kind, b);
      if (a === "c" && b && b !== "lookup") {
        const share = await (await import("@/lib/share-tokens")).resolveShareToken("portal", b);
        return share ? { dataId: share.user_id, contactId: share.entity_id, contactLanguage: null } : NOBODY;
      }
      if (a === "privacy" && b) return orgBySlug(b);
      break;
    }
    case "book": {
      if (a !== "cancel" || !b) break;
      const { hashToken } = await import("@/lib/share-tokens");
      const row = await queryOne<{ user_id: string; contact_id: string | null }>(`SELECT user_id, contact_id FROM bookings WHERE cancel_token_hash = $1`, [hashToken(b)]);
      return row ? { dataId: row.user_id, contactId: row.contact_id, contactLanguage: null } : NOBODY;
    }
    case "s": {
      const { surveyTokenHash, verifySurveyToken } = await import("@/lib/engagement/surveys");
      const requestId = verifySurveyToken(a);
      if (!requestId) return NOBODY;
      const r = await queryOne<{ user_id: string; contact_id: string | null; token_hash: string }>(`SELECT user_id, contact_id, token_hash FROM survey_requests WHERE id = $1`, [requestId]);
      return r && r.token_hash === surveyTokenHash(a) ? { dataId: r.user_id, contactId: r.contact_id, contactLanguage: null } : NOBODY;
    }
    case "u": {
      const { verifyToken } = await import("@/lib/marketing/tracking");
      const payload = verifyToken(a);
      if (payload?.kind === "unsub_contact") return { dataId: payload.dataId, contactId: payload.contactId, contactLanguage: null };
      if (payload?.kind === "unsub") {
        const target = await (await import("@/lib/marketing/campaigns")).resolveUnsubscribeRecipient(payload.recipientId);
        return target ? { dataId: target.dataId, contactId: target.contactId, contactLanguage: null } : NOBODY;
      }
      return NOBODY;
    }
    case "track": {
      const tr = await (await import("@/lib/shipping/public")).resolveTracking(a);
      return tr ? { dataId: tr.locale_hint.data_id, contactId: tr.locale_hint.contact_id, contactLanguage: null } : NOBODY;
    }
    case "tickets": {
      const access = await (await import("@/lib/ticketing/tickets")).resolveTicketAccess(a);
      if (!access) return NOBODY;
      return { ...NOBODY, dataId: access.dataId, contactLanguage: await getContactLanguageByEmail(access.dataId, access.tickets[0]?.holder_email) };
    }
    case "give":
    case "events":
    case "careers":
    case "homes":
    case "stay":
    case "reviews":
    case "f":
      return orgBySlug(a);
    case "dine": {
      const org = await orgBySlug(a);
      const rest = pathname.split("?")[0].split("/").filter(Boolean);
      if (!org.dataId || rest[2] !== "r" || !rest[3]) return org;
      const r = await (await import("@/lib/restaurant/reservations")).resolveManageToken(org.dataId, rest[3]);
      return r ? { dataId: org.dataId, contactId: r.contact_id, contactLanguage: null } : org;
    }
    case "kitchen": {
      const share = await (await import("@/lib/share-tokens")).resolveShareToken("kitchen", a);
      return { ...NOBODY, dataId: share?.user_id ?? null };
    }
    case "checkin": {
      const share = await (await import("@/lib/share-tokens")).resolveShareToken("checkin", a);
      return { ...NOBODY, dataId: share?.user_id ?? null };
    }
  }
  return { ...NOBODY, dataId: await resolvePublicDataId(pathname) };
}

/** Recipient of a public path. Per-request memoised (layout, metadata and page all ask). */
export const publicRecipient: (pathname: string) => Promise<PublicRecipient> = requestMemo((pathname: string) => load(pathname).catch(() => NOBODY));
