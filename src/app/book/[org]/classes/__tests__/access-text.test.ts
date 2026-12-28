import { describe, expect, it } from "vitest";
import { LOCALES } from "@/lib/i18n/core";
import { ACCESS_TEXT, accessLine } from "../access-text";

describe("public class access line", () => {
  it("says nothing for an open class", () => {
    expect(accessLine(null, "en")).toBeNull();
    expect(accessLine({ mode: "open", planNames: [], anyPlan: true, discountPercent: null }, "en")).toBeNull();
  });
  it("names the plans when the rule is limited to some", () => {
    expect(accessLine({ mode: "members_only", planNames: ["Gold", "Silver"], anyPlan: false, discountPercent: null }, "en")).toBe("Members only (Gold, Silver)");
  });
  it("names no plan when any plan counts or the plans are private", () => {
    expect(accessLine({ mode: "members_free", planNames: ["Gold"], anyPlan: true, discountPercent: null }, "en")).toBe("Free for members");
    expect(accessLine({ mode: "members_free", planNames: [], anyPlan: false, discountPercent: null }, "en")).toBe("Free for members");
  });
  it("fills in the discount", () => {
    expect(accessLine({ mode: "members_discount", planNames: [], anyPlan: true, discountPercent: 15 }, "en")).toBe("15% off for members");
    expect(accessLine({ mode: "members_discount", planNames: [], anyPlan: true, discountPercent: 15 }, "fr")).toBe("15 % de réduction pour les membres");
  });
  it("has every sentence in every language, with the placeholder kept", () => {
    for (const l of LOCALES) {
      const t = ACCESS_TEXT[l];
      expect(t, l).toBeDefined();
      for (const v of Object.values(t)) expect(v.length, l).toBeGreaterThan(3);
      expect(t.discountForMembers, l).toContain("{percent}");
    }
  });
});
