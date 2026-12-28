import { describe, expect, it } from "vitest";
import { renderOwnerStatementPdf } from "@/lib/pdf/owner-statement";
import type { OwnerStatementDTO } from "@/lib/property/owners";

const s: OwnerStatementDTO = {
  id: "s1", owner_id: "o1", owner_name: "Ana Owner", owner_email: "ana@example.test", property_id: "p1", property_name: "Mill House", period_key: "2026-10", currency: "USD", share_bp: 6000,
  collected_minor: 120_000, fee_minor: 12_000, costs_minor: 5_050, net_minor: 102_950, opening_minor: -2_000, payable_minor: 100_950,
  lines: [{ kind: "rent", label: "Rent October", date: "2026-10-01", amount_minor: 200_000 }, { kind: "maintenance", label: "Boiler", date: "2026-10-09", amount_minor: -8_417 }],
  status: "paid", payout: { amount_minor: 100_950, method: "bank", reference: "TR-1", paid_on: "2026-11-02" }, created_at: "2026-11-01T00:00:00.000Z",
};
const text = (x: OwnerStatementDTO) => Buffer.from(renderOwnerStatementPdf(x, { brand_name: "Acme" })).toString("latin1");

describe("owner statement PDF", () => {
  it("prints the owner, the lines and the share, and is stable", () => {
    const t = text(s);
    for (const part of ["Ana Owner", "Mill House", "Rent October", "2,000.00 USD", "-84.17 USD", "1,029.50 USD", "-20.00 USD", "1,009.50 USD", "60%", "TR-1"]) expect(t).toContain(part);
    expect(text(s)).toBe(t);
  });
  it("uses the currency's own decimals and breaks onto more pages", () => {
    const jpy = text({ ...s, currency: "JPY", payout: null });
    expect(jpy).toContain("102,950 JPY");
    expect(jpy).not.toContain("1,029.50");
    expect(text({ ...s, currency: "KWD" })).toContain("102.950 KWD");
    const many = text({ ...s, lines: Array.from({ length: 80 }, (_, i) => ({ kind: "rent" as const, label: `Line ${i}`, date: "2026-10-01", amount_minor: 1 })) });
    expect(many).toContain("Line 79");
    expect((many.match(/\/Type \/Page[^s]/g) ?? []).length).toBeGreaterThan(2);
  });
});
