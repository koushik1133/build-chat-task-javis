/** What a picker can search for (client-safe). The words are the ones shown to people. */
export const LOOKUP_KINDS = [
  "contact", "task", "quote", "invoice", "booking", "service_job", "record",
  "product", "expense", "supplier", "bill", "payment", "bill_payment", "schedule", "membership",
] as const;
export type LookupKind = (typeof LOOKUP_KINDS)[number];

export const LOOKUP_NOUN: Record<LookupKind, string> = {
  contact: "contact", task: "task", quote: "quote", invoice: "invoice", booking: "appointment", service_job: "job", record: "record",
  product: "product", expense: "expense", supplier: "supplier", bill: "bill", payment: "payment", bill_payment: "bill payment",
  schedule: "recurring invoice", membership: "membership",
};

export function isLookupKind(v: unknown): v is LookupKind {
  return typeof v === "string" && (LOOKUP_KINDS as readonly string[]).includes(v);
}

/**
 * A saved value that no record answers to: something typed by hand ("Dave", "Acme Ltd") is shown as it is, an id is
 * not. Ids here are UUIDs.
 */
export function typedValue(value: string): string | null {
  return /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.test(value) ? null : value;
}

export interface LookupItem {
  id: string;
  title: string;
  detail: string | null;
  /** When it happened or is due (ISO), shown in the reader's own format. */
  at: string | null;
}
