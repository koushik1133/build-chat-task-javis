import { describe, expect, it } from "vitest";
import { GROUPS, INDUSTRIES, LINKS, SERVICES, handsTo, receivesFrom } from "@/components/site/services";

describe("public service catalogue", () => {
  const slugs = SERVICES.map((x) => x.slug);
  it("has unique slugs and known groups", () => {
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const x of SERVICES) expect(GROUPS.some((g) => g.id === x.group), x.slug).toBe(true);
  });
  it("only links services that exist, once each", () => {
    for (const l of LINKS) expect([slugs.includes(l.from), slugs.includes(l.to), l.from !== l.to], `${l.from}>${l.to}`).toEqual([true, true, true]);
    expect(new Set(LINKS.map((l) => `${l.from}>${l.to}`)).size).toBe(LINKS.length);
  });
  it("leaves no service on its own", () => {
    for (const x of SERVICES) expect(receivesFrom(x.slug).length + handsTo(x.slug).length, x.slug).toBeGreaterThan(0);
  });
  it("industries point at real services", () => {
    for (const i of INDUSTRIES) for (const x of i.services) expect(slugs.includes(x), `${i.slug}:${x}`).toBe(true);
  });
});
