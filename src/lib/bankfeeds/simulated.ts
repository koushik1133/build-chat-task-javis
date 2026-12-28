import { createHash } from "crypto";
import { minorDigitsFor } from "@/lib/i18n/format";
import { addDaysYmd, isYmd } from "@/lib/ledger/types";
import { FeedError, type BankFeedProvider, type FeedTransaction } from "./types";

/**
 * Simulated bank: the same deterministic transactions for the same account and
 * day, so a repeated sync never invents new money. It is off in production
 * unless BANK_FEEDS_ALLOW_SIMULATED=true, because its lines are not real.
 */

const DAYS_PER_PAGE = 31;
const TOKEN_PREFIX = "simbank_";

const INSTITUTIONS = [
  { id: "sim_first", name: "Sample Bank (simulated)", country: "US" },
  { id: "sim_union", name: "Sample Credit Union (simulated)", country: "GB" },
];

const MERCHANTS: ReadonlyArray<{ text: string; major: number; dir: 1 | -1 }> = [
  { text: "Card payout", major: 420, dir: 1 },
  { text: "Customer transfer", major: 180, dir: 1 },
  { text: "Office rent", major: 950, dir: -1 },
  { text: "Fuel", major: 62, dir: -1 },
  { text: "Software subscription", major: 35, dir: -1 },
  { text: "Bank charge", major: 4, dir: -1 },
];

const hash = (s: string) => createHash("sha256").update(s).digest();

export function simulatedAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV !== "production" || env.BANK_FEEDS_ALLOW_SIMULATED === "true";
}

/** The transactions of one simulated account on one day (pure). */
export function simulatedDay(accountRef: string, ymd: string, currency: string): FeedTransaction[] {
  const h = hash(`${accountRef}|${ymd}`);
  const n = h[0] % 3;
  const unit = 10 ** minorDigitsFor(currency);
  return Array.from({ length: n }, (_, i) => {
    const m = MERCHANTS[h[1 + i] % MERCHANTS.length];
    const jitter = h[5 + i] % 50;
    return { external_id: `${accountRef}-${ymd}-${i}`, posted_at: ymd, description: m.text, amount_minor: m.dir * (m.major + jitter) * unit, reference: `SIM${h.readUInt32BE(10 + i * 4).toString(36).toUpperCase()}` };
  });
}

function seedOf(token: string): string {
  if (!token.startsWith(TOKEN_PREFIX) || token.length < TOKEN_PREFIX.length + 10) throw new FeedError("reauth", "The bank connection has ended. Connect it again.");
  return token.slice(TOKEN_PREFIX.length);
}

export const simulatedProvider: BankFeedProvider = {
  id: "simulated",
  label: "Simulated bank",
  simulated: true,
  configured: () => simulatedAllowed(),
  async institutions() {
    return INSTITUTIONS;
  },
  async connect(input) {
    if (!simulatedAllowed()) throw new FeedError("not_configured", "The simulated bank is turned off on this deployment.");
    const inst = INSTITUTIONS.find((i) => i.id === input.institution_id);
    if (!inst) throw new FeedError("invalid", "Unknown bank");
    const seed = hash(`${input.org_ref}|${inst.id}`).toString("hex").slice(0, 24);
    return {
      access_token: `${TOKEN_PREFIX}${seed}`,
      institution_name: inst.name,
      accounts: [
        { external_id: `${seed}-chk`, name: "Current account", mask: String(1000 + (hash(`${seed}chk`)[0] * 13) % 9000), currency: input.currency },
        { external_id: `${seed}-sav`, name: "Savings account", mask: String(1000 + (hash(`${seed}sav`)[0] * 13) % 9000), currency: input.currency },
      ],
    };
  },
  async transactions(token, args) {
    if (!simulatedAllowed()) throw new FeedError("not_configured", "The simulated bank is turned off on this deployment.");
    const seed = seedOf(token);
    if (!args.external_id.startsWith(seed)) throw new FeedError("invalid", "Unknown account");
    const from = args.cursor && isYmd(args.cursor) ? addDaysYmd(args.cursor, 1) : args.start_date;
    const transactions: FeedTransaction[] = [];
    let day = from;
    let last = args.cursor ?? addDaysYmd(args.start_date, -1);
    // Today is still open at the bank: it posts tomorrow.
    for (let i = 0; i < DAYS_PER_PAGE && day < args.today; i++) {
      transactions.push(...simulatedDay(args.external_id, day, args.currency));
      last = day;
      day = addDaysYmd(day, 1);
    }
    return { transactions, cursor: last, has_more: day < args.today, balance_minor: null };
  },
  async revoke() {
    /* nothing to revoke */
  },
};
