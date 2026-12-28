/** A stored event code ("invoice.paid", "crm.contact.stage_changed") in words ("Invoice paid", "Contact stage changed"). */
export function eventName(code: string): string {
  const words = code.replace(/^crm\./, "").replace(/^einvoice\b/, "e-invoice").replace(/[._]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
