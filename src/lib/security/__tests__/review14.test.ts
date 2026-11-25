import { describe, expect, it } from "vitest";
import "@/lib/agents/tools";
import { getTool, hasUntrustedOutput } from "@/lib/agents/registry";
import { AREA_FOR_ENTITY, VIEW_NEEDS_EDIT } from "@/lib/attachments/types";
import { STATIC_DATASETS } from "@/lib/reports/datasets";
import { ROUTES } from "@/lib/public-api/registry";
import { stepUpSatisfied } from "@/lib/security/two-step-policy";
import { decodeSessionClaims, verifiedFactorIds } from "@/lib/security/claims";

const jwt = (p: object) => `e30.${Buffer.from(JSON.stringify(p)).toString("base64url")}.s`;

describe("review 14", () => {
  it("tools that surface text typed by strangers are marked as outside text", () => {
    for (const n of ["reputation.summary", "reputation.draft_reply", "restaurant.tonight", "property.rent_roll", "workforce.missed_punches", "sales.pipeline"]) {
      const t = getTool(n);
      expect(t, n).toBeTruthy();
      expect(hasUntrustedOutput(t!), n).toBe(true);
    }
  });
  it("everyone's pay takes the same right in reports and the API as on the pay run screen", () => {
    expect(STATIC_DATASETS.pay_run_lines.area).toBe("settings");
    expect(ROUTES.listPayRuns.scope).toBe("read:settings");
    expect(ROUTES.getPayRun.scope).toBe("read:settings");
  });
  it("applicants' papers need the right to decide", () => {
    expect(AREA_FOR_ENTITY.property_application).toBe("billing");
    expect(VIEW_NEEDS_EDIT.has("property_application")).toBe(true);
  });
  it("a second factor in the token is not a fresh first factor", () => {
    const now = 10_000_000;
    const c = decodeSessionClaims(jwt({ sub: "u", aal: "aal2", amr: [{ method: "totp", timestamp: now / 1000 }, { method: "password", timestamp: 1 }] }))!;
    expect(c.lastAuthAt).toBe(1000);
    expect(c.signedInAt).toBe(1000);
    expect(stepUpSatisfied({ hasFactor: false, lastAuthAt: c.lastAuthAt, lastSecondFactorAt: null, stepUpUntil: null }, now)).toBe(false);
  });
  it("only verified factors have ids that can count", () => {
    expect(verifiedFactorIds({ factors: [{ id: "a", status: "unverified" }, { id: "b", status: "verified" }] })).toEqual(["b"]);
    expect(verifiedFactorIds(null)).toEqual([]);
  });
});
