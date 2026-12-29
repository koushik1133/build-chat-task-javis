/** Limits and text helpers for ticket replies. No server imports: the reply boxes use this too. */

export const TICKET_MESSAGE_MAX = 20_000;
/** What a customer may write in one reply from the portal. */
export const PORTAL_REPLY_MAX = 5_000;
export const SAVED_REPLY_TITLE_MAX = 120;
/** Half of what a ticket message may hold, which leaves room for filled-in blanks. */
export const SAVED_REPLY_BODY_MAX = 10_000;

/** The blanks a saved reply may contain, in the order they are offered. */
export const REPLY_BLANKS = ["customer_name", "ticket_number", "business_name"] as const;
export type ReplyBlank = (typeof REPLY_BLANKS)[number];

/** Used when a detail is missing, so "Hi {{customer_name}}," still reads well. */
const FALLBACK: Record<ReplyBlank, string> = {
  customer_name: "there",
  ticket_number: "your ticket",
  business_name: "our team",
};

/**
 * Fill the blanks as plain text, in one pass, so a customer's name that looks like a blank is not filled again.
 * Anything else in double braces is left as typed, for the person sending to notice.
 */
export function fillSavedReply(body: string, values: Partial<Record<ReplyBlank, string | null>>): string {
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (whole, name: string) => {
    const key = name.toLowerCase() as ReplyBlank;
    if (!REPLY_BLANKS.includes(key)) return whole;
    return values[key]?.trim() || FALLBACK[key];
  });
}

/** Put `text` into a draft at the cursor. Nothing already typed is removed. */
export function insertAt(draft: string, text: string, cursor: number | null | undefined): { value: string; cursor: number } {
  const at = Math.min(Math.max(cursor ?? draft.length, 0), draft.length);
  return { value: draft.slice(0, at) + text + draft.slice(at), cursor: at + text.length };
}
