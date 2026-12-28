import { describe, expect, it } from "vitest";
import {
  allocateSequential,
  csvCell,
  feeBreakdown,
  formatReceiptNumber,
  giftAidCsv,
  giftAidEligibility,
  giftAidValue,
  isUkPostcode,
  matchFor,
  nextPledgeDue,
  pledgeDueAt,
  planMatches,
  pledgeInstalment,
  processingFee,
  progressOf,
  receiptLegalText,
  renderTemplate,
  rfmSegment,
  taxYearOf,
  type CounterStore,
  type DonorStats,
  type GiftAidCandidate,
} from "../pure";

const FEE = { pct_bp: 290, fixed_minor: 30 };

describe("fee coverage", () => {
  it("estimates the fee with half-up rounding plus the fixed part", () => {
    expect(processingFee(1000, FEE)).toBe(29 + 30);
    expect(processingFee(0, FEE)).toBe(0);
    expect(processingFee(5000, { pct_bp: 0, fixed_minor: 0 })).toBe(0);
  });

  it("without cover the org absorbs the fee", () => {
    const b = feeBreakdown(1000, FEE, false);
    expect(b).toMatchObject({ amount_minor: 1000, total_minor: 1000, fee_minor: 59, net_minor: 941, fee_covered: false });
  });

  it("covering fees grosses up so the org nets at least the gift, never more than one unit over", () => {
    for (const amount of [100, 999, 1000, 2500, 5000, 12345, 100000, 7]) {
      for (const cfg of [FEE, { pct_bp: 200, fixed_minor: 0 }, { pct_bp: 0, fixed_minor: 25 }, { pct_bp: 350, fixed_minor: 20 }]) {
        const b = feeBreakdown(amount, cfg, true);
        expect(b.net_minor, `${amount} ${JSON.stringify(cfg)}`).toBeGreaterThanOrEqual(amount);
        expect(b.net_minor - amount).toBeLessThanOrEqual(1);
        expect(b.total_minor - b.fee_minor).toBe(b.net_minor);
        expect(b.fee_minor).toBe(processingFee(b.total_minor, cfg));
        // Minimal: one unit less would net below the gift.
        expect(b.total_minor - 1 - processingFee(b.total_minor - 1, cfg)).toBeLessThan(amount);
      }
    }
    expect(feeBreakdown(1000, FEE, true)).toMatchObject({ total_minor: 1061, fee_minor: 61, net_minor: 1000 });
  });
});

describe("matching gifts", () => {
  it("applies the ratio and stops at the remaining cap", () => {
    expect(matchFor(5000, { ratio_bp: 10000, cap_minor: 100000, matched_minor: 0 })).toBe(5000);
    expect(matchFor(5000, { ratio_bp: 20000, cap_minor: 100000, matched_minor: 0 })).toBe(10000);
    expect(matchFor(5000, { ratio_bp: 5000, cap_minor: 100000, matched_minor: 0 })).toBe(2500);
    expect(matchFor(5000, { ratio_bp: 10000, cap_minor: 100000, matched_minor: 98000 })).toBe(2000);
    expect(matchFor(5000, { ratio_bp: 10000, cap_minor: 100000, matched_minor: 100000 })).toBe(0);
    expect(matchFor(333, { ratio_bp: 15000, cap_minor: 100000, matched_minor: 0 })).toBe(499);
  });

  it("plans each active offer in currency and window, skipping exhausted ones", () => {
    const at = new Date("2026-06-01T00:00:00Z");
    const plan = planMatches(
      4000,
      "USD",
      [
        { id: "a", ratio_bp: 10000, cap_minor: 3000, matched_minor: 0, currency: "USD" },
        { id: "b", ratio_bp: 10000, cap_minor: 1000, matched_minor: 1000, currency: "USD" },
        { id: "c", ratio_bp: 10000, cap_minor: 9000, matched_minor: 0, currency: "EUR" },
        { id: "d", ratio_bp: 10000, cap_minor: 9000, matched_minor: 0, currency: "USD", ends_at: "2026-05-01T00:00:00Z" },
        { id: "e", ratio_bp: 10000, cap_minor: 9000, matched_minor: 0, currency: "USD", status: "paused" },
        { id: "f", ratio_bp: 5000, cap_minor: 9000, matched_minor: 0, currency: "USD", starts_at: "2026-01-01T00:00:00Z" },
      ],
      at
    );
    expect(plan).toEqual([{ id: "a", amount_minor: 3000 }, { id: "f", amount_minor: 2000 }]);
  });
});

describe("RFM segmentation", () => {
  const now = new Date("2026-11-01T00:00:00Z");
  const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();
  const base: DonorStats = { lifetime_minor: 5000, gift_count: 1, gifts_12m: 1, largest_minor: 5000, first_gift_at: daysAgo(200), last_gift_at: daysAgo(200), recurring_active: false };

  it("names segments from recency, frequency and value", () => {
    expect(rfmSegment({ ...base, first_gift_at: daysAgo(10), last_gift_at: daysAgo(10) }, now).segment).toBe("new");
    expect(rfmSegment(base, now).segment).toBe("one_time");
    expect(rfmSegment({ ...base, last_gift_at: daysAgo(300) }, now).segment).toBe("at_risk");
    expect(rfmSegment({ ...base, last_gift_at: daysAgo(500), first_gift_at: daysAgo(900) }, now).segment).toBe("lapsed");
    expect(rfmSegment({ ...base, recurring_active: true, gift_count: 6, gifts_12m: 6, last_gift_at: daysAgo(20) }, now).segment).toBe("recurring");
    expect(rfmSegment({ ...base, gift_count: 8, gifts_12m: 5, last_gift_at: daysAgo(40), first_gift_at: daysAgo(700) }, now).segment).toBe("loyal");
    expect(rfmSegment({ ...base, lifetime_minor: 150_000, gift_count: 2, gifts_12m: 1, last_gift_at: daysAgo(100) }, now).segment).toBe("major");
    expect(rfmSegment({ ...base, lifetime_minor: 500_000, gift_count: 12, gifts_12m: 6, last_gift_at: daysAgo(5), first_gift_at: daysAgo(800) }, now).segment).toBe("champion");
    expect(rfmSegment({ ...base, gift_count: 0, last_gift_at: null }, now).segment).toBe("lapsed");
  });

  it("scores 1-5 with recent, frequent, generous donors highest", () => {
    const top = rfmSegment({ ...base, lifetime_minor: 1_000_000, gift_count: 20, gifts_12m: 12, last_gift_at: daysAgo(1) }, now);
    expect(top).toMatchObject({ r: 5, f: 5, m: 5 });
    const low = rfmSegment({ ...base, lifetime_minor: 100, gifts_12m: 0, last_gift_at: daysAgo(400) }, now);
    expect(low).toMatchObject({ r: 1, f: 1, m: 1 });
  });
});

describe("receipt numbering", () => {
  /** In-memory compare-and-set store that yields between read and write so callers interleave. */
  function racyStore(): CounterStore & { writes: number } {
    const m = new Map<string, number>();
    const tick = () => new Promise<void>((r) => setTimeout(r, Math.random() * 3));
    const s = {
      writes: 0,
      async read(k: string) {
        await tick();
        return m.has(k) ? (m.get(k) as number) : null;
      },
      async insertFirst(k: string, next: number) {
        await tick();
        if (m.has(k)) return false;
        m.set(k, next);
        s.writes++;
        return true;
      },
      async cas(k: string, expected: number, next: number) {
        await tick();
        if (m.get(k) !== expected) return false;
        m.set(k, next);
        s.writes++;
        return true;
      },
    };
    return s;
  }

  it("concurrent allocations are unique and gap-free", async () => {
    const store = racyStore();
    const got = await Promise.all(Array.from({ length: 40 }, () => allocateSequential(store, "fund_receipt:2026", 200)));
    expect(new Set(got).size).toBe(40);
    expect([...got].sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(store.writes).toBe(40);
  });

  it("separate years count separately and format with the prefix", async () => {
    const store = racyStore();
    expect(await allocateSequential(store, "fund_receipt:2025")).toBe(1);
    expect(await allocateSequential(store, "fund_receipt:2026")).toBe(1);
    expect(await allocateSequential(store, "fund_receipt:2026")).toBe(2);
    expect(formatReceiptNumber("GIVE", 2026, 2)).toBe("GIVE-2026-000002");
    expect(formatReceiptNumber("bad prefix!", 2026, 7)).toBe("RCPT-2026-000007");
  });

  it("gives up after too much contention instead of looping forever", async () => {
    const stuck: CounterStore = { read: async () => 5, insertFirst: async () => false, cas: async () => false };
    await expect(allocateSequential(stuck, "k", 3)).rejects.toThrow(/contention/);
  });
});

describe("Gift Aid", () => {
  const ok: GiftAidCandidate = { gift_aid: true, status: "succeeded", currency: "GBP", amount_minor: 2000, gift_aid_first_name: "Ada", gift_aid_last_name: "Lovelace", gift_aid_house: "12", gift_aid_postcode: "SW1A 1AA", gift_aid_declared_at: "2026-05-01T00:00:00Z", gift_aid_claim_id: null };

  it("needs a declaration, GBP, a completed unclaimed gift, full name, house and a UK postcode", () => {
    expect(giftAidEligibility(ok, true)).toBe("ok");
    expect(giftAidEligibility(ok, false)).toBe("not_enabled");
    expect(giftAidEligibility({ ...ok, gift_aid: false }, true)).toBe("no_declaration");
    expect(giftAidEligibility({ ...ok, gift_aid_declared_at: null }, true)).toBe("no_declaration");
    expect(giftAidEligibility({ ...ok, currency: "USD" }, true)).toBe("not_gbp");
    expect(giftAidEligibility({ ...ok, status: "refunded" }, true)).toBe("not_succeeded");
    expect(giftAidEligibility({ ...ok, gift_aid_claim_id: "c1" }, true)).toBe("already_claimed");
    expect(giftAidEligibility({ ...ok, gift_aid_last_name: " " }, true)).toBe("missing_name");
    expect(giftAidEligibility({ ...ok, gift_aid_house: "" }, true)).toBe("missing_address");
    expect(giftAidEligibility({ ...ok, gift_aid_postcode: "90210" }, true)).toBe("invalid_postcode");
    expect(giftAidEligibility({ ...ok, amount_minor: 0 }, true)).toBe("zero_amount");
  });

  it("validates UK postcodes and values the claim at 25%", () => {
    for (const pc of ["SW1A 1AA", "sw1a1aa", "EC1A 1BB", "M1 1AE", "B33 8TH", "CR2 6XH", "DN55 1PT", "GIR 0AA"]) expect(isUkPostcode(pc), pc).toBe(true);
    for (const pc of ["", "12345", "ABC", "SW1A 1A", "QQ1 1AA"]) expect(isUkPostcode(pc), pc).toBe(false);
    expect(giftAidValue(10000)).toBe(2500);
    expect(giftAidValue(1001)).toBe(250);
  });

  it("exports the HMRC schedule columns with formula-safe cells", () => {
    const csv = giftAidCsv([{ title: "Dr", first_name: "Ada", last_name: "Lovelace", house: "12", postcode: "sw1a1aa", date: "2026-05-03T10:00:00Z", amount_minor: 2550 }, { first_name: "=cmd", last_name: "O'Brien, Jr", house: "Flat 2", postcode: "M1 1AE", date: "2026-12-31T23:00:00Z", amount_minor: 1000, sponsored: true }]);
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe("Item,Title,First name or initial,Last name,House name or number,Postcode,Aggregated donations,Sponsored event,Donation date,Amount");
    expect(lines[1]).toBe("1,Dr,Ada,Lovelace,12,SW1A 1AA,,,03/05/26,25.50");
    expect(lines[2]).toBe(`2,,'=cmd,"O'Brien, Jr",Flat 2,M1 1AE,,Yes,31/12/26,10.00`);
    expect(csvCell('a"b')).toBe('"a""b"');
  });
});

describe("receipt wording and tax years", () => {
  it("uses country wording unless the org supplies its own", () => {
    expect(receiptLegalText({ country: "IN", legal_name: "Seva Trust", registration_number: "AAATS1234F23DL01", tax_id: "AAATS1234F" })).toMatch(/80G.*AAATS1234F23DL01.*PAN of the organisation: AAATS1234F/);
    expect(receiptLegalText({ country: "US", legal_name: "Open Shelter", tax_id: "12-3456789" })).toMatch(/501\(c\)\(3\).*EIN 12-3456789.*No goods or services/);
    expect(receiptLegalText({ country: "UK", legal_name: "River Trust", registration_number: "1234567" })).toMatch(/registered charity \(number 1234567\).*25p/);
    expect(receiptLegalText({ country: "OTHER", legal_name: "X", legal_text: "Custom words." })).toBe("Custom words.");
  });

  it("India runs April-March; others the calendar year", () => {
    expect(taxYearOf(new Date("2026-03-31T12:00:00Z"), "IN")).toBe(2025);
    expect(taxYearOf(new Date("2026-04-01T00:00:00Z"), "IN")).toBe(2026);
    expect(taxYearOf(new Date("2026-03-31T12:00:00Z"), "US")).toBe(2026);
  });
});

describe("templates, progress, pledges", () => {
  it("renders known placeholders and drops unknown ones", () => {
    expect(renderTemplate("Hi {{donor_name}}, {{amount}} {{secret}}!\n\n\n\nBye", { donor_name: "Ada", amount: "$10" })).toBe("Hi Ada, $10 !\n\nBye");
  });
  it("progress caps at 100% and handles no goal", () => {
    expect(progressOf(9000, 2000, 10000, 3, 4).pct).toBe(100);
    expect(progressOf(2500, 0, 10000, 1, 1).pct).toBe(25);
    expect(progressOf(2500, 0, 0, 1, 1).pct).toBeNull();
  });
  it("pledge schedule keeps the day of month and the last instalment absorbs rounding", () => {
    expect(nextPledgeDue(new Date("2026-01-31T00:00:00Z"), "monthly")?.toISOString().slice(0, 10)).toBe("2026-02-28");
    expect(nextPledgeDue(new Date("2026-01-15T00:00:00Z"), "quarterly")?.toISOString().slice(0, 10)).toBe("2026-04-15");
    expect(nextPledgeDue(new Date("2026-01-15T00:00:00Z"), "one_time")).toBeNull();
    // Counted from the start: the 31st comes back after February.
    expect([1, 2].map((n) => pledgeDueAt(new Date("2026-01-31T00:00:00Z"), "monthly", n).toISOString().slice(0, 10))).toEqual(["2026-02-28", "2026-03-31"]);
    expect(pledgeInstalment(10000, 3, 0)).toBe(3334);
    expect(pledgeInstalment(10000, 3, 6668)).toBe(3332);
  });
});
