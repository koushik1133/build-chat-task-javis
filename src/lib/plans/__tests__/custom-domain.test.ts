import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { listPlans, OFFERED_FEATURES, suggestFeaturePlan } from "../catalog";

describe("custom domains, which are not built", () => {
  it("no plan includes them and the plan tables do not list them", () => {
    expect(OFFERED_FEATURES).not.toContain("custom_domain");
    for (const p of listPlans()) expect(p.entitlements.features.custom_domain).toBe(false);
    expect(suggestFeaturePlan("free", "custom_domain")).toBeNull();
    expect(readFileSync(join(process.cwd(), "src/components/plans/plan-grid.tsx"), "utf8")).toContain("OFFERED_FEATURES.map(");
  });

  it("the branding screen offers no field and never sends one, so a saved address stays", () => {
    const src = readFileSync(join(process.cwd(), "src/app/(app)/settings/branding/page.tsx"), "utf8");
    expect(src).not.toContain('"custom_domain"');
  });
});
