import type { OwingCustomer, StatementBatch } from "@/lib/money/statement-send";

/** The most customers one send takes (MAX_STATEMENTS on the server). */
export const MAX_CHOSEN = 50;

export const BLOCKED_TEXT: Record<NonNullable<OwingCustomer["blocked"]>, string> = {
  no_email: "No email address on their record",
  opted_out: "Asked not to be emailed",
  sent_recently: "Already emailed a statement in the last 20 hours",
};

/** Everyone who can be emailed now, up to one send's worth. */
export function chooseAllOwing(customers: readonly OwingCustomer[]): string[] {
  return customers.filter((c) => c.blocked === null).slice(0, MAX_CHOSEN).map((c) => c.contact_id);
}

/** What happened, naming those who were not emailed and why. */
export function batchMessage(batch: StatementBatch, customers: readonly OwingCustomer[]): string {
  const n = batch.sent.length;
  const head = n === 0 ? "No statements were sent." : `Statement emailed to ${n} customer${n === 1 ? "" : "s"}.`;
  if (batch.skipped.length === 0) return head;
  const names = new Map(customers.map((c) => [c.contact_id, c.name]));
  const shown = batch.skipped.slice(0, 5).map((s) => `${s.name ?? names.get(s.contact_id) ?? "A customer"}: ${s.detail}`);
  const rest = batch.skipped.length - shown.length;
  return `${head} Not sent: ${shown.join(" ")}${rest > 0 ? ` And ${rest} more.` : ""}`;
}
