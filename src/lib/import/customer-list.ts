import { normaliseHeader } from "./mapping";

/**
 * Does this file look like a list of people the business has already served (a customer export from a till,
 * booking or invoicing tool) rather than a list of new enquiries? Pure and client-safe: the import screen uses it
 * to preselect "existing customers" so imported customers do not show up as stalled leads a week later.
 *
 * It looks at the column names only. Two weak hints (a spend or visit column) or one strong hint is enough; a file
 * with its own stage/status column is left alone because every row already says what it is.
 */

/** Headers that say "this person has bought from us". */
const STRONG = [
  /\b(total|lifetime|amount) (spend|spent|sales|revenue|value)\b/,
  /\b(transaction|order|purchase|visit|booking|appointment) (count|total)\b/,
  /\bnumber of (orders|visits|purchases|bookings|appointments)\b/,
  /\b(orders|visits|purchases)\b/,
  /\b(first|last|latest|most recent) (visit|order|purchase|booking|appointment|transaction)\b/,
  /\bcustomer since\b/,
  /\bloyalty\b/,
  /\b(square|shopify|stripe|toast|lightspeed|vend|mindbody|fresha|treatwell) (customer )?id\b/,
  /\bcustomer (id|number|no|since|status)\b/,
];

/** Weaker: the file calls its people customers or clients, or carries an account balance. */
const WEAK = [/\bcustomers?\b/, /\bclients?\b/, /\bmember(ship)?\b/, /\bbalance\b/, /\bspend\b/, /\bcreation source\b/];

/** Headers that mean the file already carries a stage per row. */
const STAGE = new Set(["stage", "lifecycle", "lifecycle stage", "status", "lead status", "pipeline stage"]);

export interface CustomerListGuess {
  looksLikeCustomerList: boolean;
  /** Lifecycle to preselect on the import screen. */
  suggestedLifecycle: "customer" | "lead";
  /** The headers that gave it away, for a plain explanation on screen. */
  because: string[];
}

export function detectCustomerList(headers: readonly string[]): CustomerListGuess {
  const normalised = headers.map((h) => ({ raw: h, n: normaliseHeader(h) })).filter((h) => h.n);
  const hasStage = normalised.some((h) => STAGE.has(h.n));
  const strong = normalised.filter((h) => STRONG.some((re) => re.test(h.n)));
  const weak = normalised.filter((h) => !strong.includes(h) && WEAK.some((re) => re.test(h.n)));
  const looks = !hasStage && (strong.length >= 1 || weak.length >= 2);
  return {
    looksLikeCustomerList: looks,
    suggestedLifecycle: looks ? "customer" : "lead",
    because: looks ? [...strong, ...weak].map((h) => h.raw).slice(0, 4) : [],
  };
}
