export type AddPayment = "cash" | "invoice" | "pay_link";

/** What to tell staff afterwards: only what really happened (nothing is emailed to a customer without an address). */
export function addedText({ who, plan, payment, owes, emailed }: { who: string; plan: string; payment: AddPayment; owes: boolean; emailed: boolean }): string {
  if (!owes) return `${who} is now a member of ${plan}.`;
  if (payment === "cash") return `${who} is now a member of ${plan}. The payment was recorded.`;
  if (payment === "invoice") return `${who} is now a member of ${plan}. ${emailed ? "An invoice was emailed to them." : "They have no email address, so send them the invoice yourself."}`;
  return `${who} will become a member of ${plan} once they pay. ${emailed ? "A pay link was emailed to them." : "They have no email address, so copy the pay link and send it yourself."}`;
}
