import type { MessageKey } from "@/lib/i18n";

/** Plain explanations for stable payment codes on customer pages (client-safe). */
export const PAYMENT_ERROR_KEYS: Partial<Record<string, MessageKey>> = {
  payment_being_checked: "public.pay.checking",
  payments_not_set_up: "public.pay.unavailable",
  payment_unavailable: "public.pay.unavailable",
  payments_unavailable: "public.pay.unavailable",
  not_available: "public.pay.unavailable",
  provider_unavailable: "public.pay.unavailable",
  currency_unsupported: "public.pay.unavailable",
  saved_methods_inr_only: "public.card.unavailable",
  phone_required: "public.card.unavailablePhone",
  authentication_required: "public.instalments.bankConfirm",
};

/** Why a card cannot be kept here. */
export function cardReasonKey(reason: string | null | undefined): MessageKey {
  return reason === "phone_required" ? "public.card.unavailablePhone" : "public.card.unavailable";
}
