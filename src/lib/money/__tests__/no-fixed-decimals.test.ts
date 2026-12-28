import { readdirSync, readFileSync } from "fs";
import path from "path";
import { describe, expect, it } from "vitest";

/**
 * Amounts are in their currency's own minor units, so money is never divided or multiplied by 100: use
 * src/lib/money/minor.ts. A line that does so for another reason (percentages, basis points, hours) is fine;
 * the few that really are a two-decimal currency are listed here.
 */
const ALLOWED: ReadonlyArray<{ file: string; why: string; has: string }> = [
  { file: "src/lib/fundraising/pure.ts", has: "(r.amount_minor / 100).toFixed(2)", why: "tax authority schedule, always GBP" },
  { file: "src/lib/tax-compliance/einvoice/india-irp.ts", has: "Math.round(minor) / 100", why: "always INR" },
  { file: "src/lib/import/targets.ts", has: "n(r.deal_value)", why: "contact deal value is a NUMERIC(12,2) without a currency" },
  { file: "src/lib/tax-compliance/einvoice/india-irp.ts", has: "RndOffAmt", why: "always INR" },
  { file: "src/lib/fundraising/donors.ts", has: "const legacy =", why: "old donor table, always USD" },
  { file: "src/lib/payments/currency.ts", has: "STRIPE_WHOLE_ONLY.has(c)", why: "the provider's own rule for whole amounts" },
  { file: "src/lib/engagement/pure.ts", has: "promoters", why: "score, not money" },
  { file: "src/lib/plans/catalog.ts", has: "plan.price.month * 12", why: "percentage saved" },
  { file: "src/app/page.tsx", has: "PLANS.starter.price.month / 100", why: "plan price shown in USD" },
];

const MONEY = /minor|amount|price|cost|fee|total|budget|deposit|balance|gross|salary|refund|float\b|money/i;
const BY_100 = /(?<![\d_])(?:\/ ?100(?![\d_])|\* ?100(?![\d_])|\/ ?1200(?![\d_])|% ?100(?![\d_]))/;
// Shares, percentages and rates of money are not a change of unit.
const NOT_UNIT = /percent|pct|rate_bp|_bp\b|Bp\b|\bbp\b|taxable|10_000|% ?of|%`|%"|%\)|%\}|\bpct\(|round2|r2\(|hours|micros|progress|utilis|winRate|WinProbability|impressions|width:|discount_bp|tax_rate|response_rate|average|minor_units|\(p\) \/ 100|\* p\) ?\/ ?100/i;

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "__tests__" && e.name !== "__integration__" && e.name !== "node_modules") yield* sources(p);
    } else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) yield p;
  }
}

describe("money is not tied to two decimals", () => {
  it("no source line turns minor units into an amount with a fixed 100", () => {
    const root = process.cwd();
    const hits: string[] = [];
    for (const file of sources(path.join(root, "src"))) {
      const rel = path.relative(root, file).split(path.sep).join("/");
      readFileSync(file, "utf8")
        .split("\n")
        .forEach((line, i) => {
          const code = line.trim();
          if (code.startsWith("//") || code.startsWith("*") || code.startsWith("/*")) return;
          if (!BY_100.test(line) || !MONEY.test(line) || NOT_UNIT.test(line)) return;
          if (ALLOWED.some((a) => a.file === rel && line.includes(a.has))) return;
          hits.push(`${rel}:${i + 1}: ${code.slice(0, 160)}`);
        });
    }
    expect(hits).toEqual([]);
  });
});
