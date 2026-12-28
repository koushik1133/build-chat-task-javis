import { enqueueNotification } from "@/lib/notifications/outbox";
import { businessName } from "@/lib/money/quotes";
import { fmtMinorMoney as formatMoney } from "@/lib/money/minor";
import { logger } from "@/lib/log/logger";
import { emailText } from "@/lib/i18n/email";
import { getRecipientI18n } from "@/lib/i18n/public-server";
import { localiseThankYou, tributeText } from "./messages";
import { renderTemplate, type TemplateVar, type ThankYouTemplate, type TributeKind } from "./pure";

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
  input: { to: string; kind: TributeKind; name: string; donorName: string | null; campaign: string | null; message?: string | null; donationId: string; tpl: ThankYouTemplate }
): Promise<boolean> {
  const { locale: preferred } = await getRecipientI18n(dataId, { email: input.to });
  const { tpl, locale } = localiseThankYou("tribute", input.tpl, preferred);
  const id = await sendDonorEmail(
    dataId,
    input.to,
    tpl,
    { donor_name: input.donorName ?? emailText("email.donation.someone", locale), campaign: input.campaign ?? emailText("email.donation.ourWork", locale), tribute_phrase: tributeText(input.kind, input.name, locale), tribute_message: input.message?.trim() ? `"${input.message.trim()}"` : "" },
    { kind: "fundraising_tribute", donation_id: input.donationId }
  );
  return Boolean(id);
}
