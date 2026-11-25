/**
 * Who a public billing/document link is addressed to — just enough to pick the
 * page language (server only). Read-only: no "viewed" stamps, no token
 * touches; the page's own API call does that. Any failure resolves to an empty
 * context so the page still renders (in the org/browser default language).
 */
import { cache } from "react";
import { queryOne } from "@/lib/dsql";
import { hashToken } from "@/lib/share-tokens";
import { getContactLanguage, getContactLanguageByEmail, getPublicT } from "@/lib/i18n/public-server";
import type { I18nBundle } from "@/lib/i18n/public";

export interface PublicDocLocaleContext {
  /** Org data id (owner_user_id) — supplies the org default locale/currency/timezone. */
  dataId: string | null;
  contactId: string | null;
  /** Already-resolved recipient language, when the recipient is not a CRM contact id. */
  contactLanguage: string | null;
}

const EMPTY: PublicDocLocaleContext = { dataId: null, contactId: null, contactLanguage: null };

export type PublicDocKind = "quote" | "invoice" | "pay" | "sign" | "plan" | "credits" | "deposit" | "payment_plan" | "card_request" | "review";

const validToken = (token: string) => Boolean(token) && token.length <= 128 && /^[A-Za-z0-9_-]+$/.test(token);

async function shareRow(kind: "quote" | "invoice" | "pay" | "sign" | "deposit" | "payment_plan" | "card_request" | "review", token: string) {
  return queryOne<{ user_id: string; entity_id: string; recipient: string | null }>(
    `SELECT user_id, entity_id, recipient FROM share_tokens WHERE token_hash = $1 AND kind = $2 AND revoked_at IS NULL`,
    [hashToken(token), kind]
  ).catch(() =>
    queryOne<{ user_id: string; entity_id: string; recipient: string | null }>(
      `SELECT user_id, entity_id, NULL::text AS recipient FROM share_tokens WHERE token_hash = $1 AND kind = $2 AND revoked_at IS NULL`,
      [hashToken(token), kind]
    )
  );
}

async function resolve(kind: PublicDocKind, token: string): Promise<PublicDocLocaleContext> {
  if (!validToken(token)) return EMPTY;
  switch (kind) {
    case "quote":
    case "invoice":
    case "pay": {
      const share = await shareRow(kind, token);
      if (!share) return EMPTY;
      const table = kind === "quote" ? "quotes" : "invoices";
      const row = await queryOne<{ contact_id: string | null }>(`SELECT contact_id FROM ${table} WHERE id = $1 AND user_id = $2`, [share.entity_id, share.user_id]).catch(() => null);
      const contactLanguage = row?.contact_id ? null : await getContactLanguageByEmail(share.user_id, share.recipient);
      return { dataId: share.user_id, contactId: row?.contact_id ?? null, contactLanguage };
    }
    case "sign": {
      const share = await shareRow("sign", token);
      if (!share) return EMPTY;
      const row = await queryOne<{ email: string | null; contact_id: string | null }>(
        `SELECT s.email, d.contact_id FROM document_signers s JOIN documents d ON d.id = s.document_id AND d.user_id = s.user_id WHERE s.id = $1 AND s.user_id = $2`,
        [share.entity_id, share.user_id]
      ).catch(() => null);
      // The signer may not be the document's contact: their own CRM record wins, then the document's contact.
      const contactLanguage =
        (await getContactLanguageByEmail(share.user_id, row?.email ?? share.recipient)) ?? (await getContactLanguage(share.user_id, row?.contact_id ?? null));
      return { dataId: share.user_id, contactId: null, contactLanguage };
    }
    case "deposit":
    case "payment_plan":
    case "card_request":
    case "review": {
      const share = await shareRow(kind, token);
      if (!share) return EMPTY;
      const table = { deposit: "deposits", payment_plan: "payment_plans", card_request: "saved_payment_methods", review: "review_requests" }[kind];
      const row = await queryOne<{ contact_id: string | null }>(`SELECT contact_id FROM ${table} WHERE id = $1 AND user_id = $2`, [share.entity_id, share.user_id]).catch(() => null);
      return { dataId: share.user_id, contactId: row?.contact_id ?? null, contactLanguage: null };
    }
    case "plan":
    case "credits": {
      const table = kind === "plan" ? "plan_invoices" : "ai_credit_purchases";
      const row = await queryOne<{ user_id: string }>(`SELECT user_id FROM ${table} WHERE token_hash = $1`, [hashToken(token)]).catch(() => null);
      return row ? { dataId: row.user_id, contactId: null, contactLanguage: null } : EMPTY;
    }
  }
}

/** Locale context for a public link (deduplicated per request, so metadata + page share one lookup). */
export const publicDocLocaleContext = cache(async (kind: PublicDocKind, token: string): Promise<PublicDocLocaleContext> => {
  try {
    return await resolve(kind, token);
  } catch {
    return EMPTY;
  }
});

/**
 * Translator + formatters for a public billing/document page, addressed to the
 * link's recipient: `?lang=` → switcher cookie → contact language → org default → browser → en.
 */
export async function getPublicDocI18n(kind: PublicDocKind, token: string, lang?: string | string[] | null): Promise<I18nBundle> {
  const ctx = await publicDocLocaleContext(kind, token);
  return getPublicT({ lang, dataId: ctx.dataId, contactId: ctx.contactId, contactLanguage: ctx.contactLanguage });
}

/** Org data id for a public org slug (portal lookup), or null. */
export const publicOrgDataId = cache(async (slug: string): Promise<string | null> => {
  if (!slug || slug.length > 100) return null;
  const row = await queryOne<{ owner_user_id: string }>(`SELECT owner_user_id FROM organizations WHERE slug = $1`, [slug]).catch(() => null);
  return row?.owner_user_id ?? null;
});
