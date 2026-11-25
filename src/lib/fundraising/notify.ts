import { enqueueNotification } from "@/lib/notifications/outbox";
import { businessName } from "@/lib/money/quotes";
import { formatMoney } from "@/lib/money/items";
import { logger } from "@/lib/log/logger";
import { renderTemplate, tributePhrase, type TemplateVar, type ThankYouTemplate, type TributeKind } from "./pure";

/**
 * Donor messages through the notification outbox. Thank-yous, receipts and tribute notices are
 * transactional (they describe a gift the donor just made), so they do not need marketing consent.
 * Appeals go through the marketing module, which enforces consent.
 */

export async function sendDonorEmail(
  dataId: string,
  to: string | null | undefined,
  tpl: ThankYouTemplate,
  vars: Partial<Record<TemplateVar, string>>,
  data: Record<string, unknown>
): Promise<string | null> {
  const recipient = to?.trim();
  if (!recipient) return null;
  try {
    const org = vars.org ?? (await businessName(dataId));
    const all = { ...vars, org };
    return await enqueueNotification(dataId, {
      channel: "email",
      recipient,
      subject: renderTemplate(tpl.subject, all).slice(0, 300),
      body: renderTemplate(tpl.body, all),
      data: { category: "billing", ...data },
    });
  } catch (err) {
    logger.warn("fundraising email failed", { kind: String(data.kind ?? ""), err: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

export function money(minor: number, currency: string): string {
  return formatMoney(minor, currency);
}

export async function notifyTribute(
  dataId: string,
  input: { to: string; kind: TributeKind; name: string; donorName: string; campaign: string; message?: string | null; donationId: string; tpl: ThankYouTemplate }
): Promise<boolean> {
  const id = await sendDonorEmail(
    dataId,
    input.to,
    input.tpl,
    { donor_name: input.donorName, campaign: input.campaign, tribute_phrase: tributePhrase(input.kind, input.name), tribute_message: input.message?.trim() ? `"${input.message.trim()}"` : "" },
    { kind: "fundraising_tribute", donation_id: input.donationId }
  );
  return Boolean(id);
}
