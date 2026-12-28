import { beforeEach, describe, expect, it, vi } from "vitest";

const org = vi.hoisted(() => ({ getOrgSettings: vi.fn<(dataId: string) => Promise<{ currency: string }>>() }));
vi.mock("@/lib/org-settings", () => org);

import { getWorkspaceCurrency, resolveCurrency } from "@/lib/money/workspace-currency";

beforeEach(() => org.getOrgSettings.mockReset());

describe("getWorkspaceCurrency", () => {
  it("returns the organisation currency of that workspace", async () => {
    org.getOrgSettings.mockResolvedValue({ currency: "INR" });
    expect(await getWorkspaceCurrency("org1")).toBe("INR");
    expect(org.getOrgSettings).toHaveBeenCalledWith("org1");
  });

  it("upper-cases a stored lower-case code", async () => {
    org.getOrgSettings.mockResolvedValue({ currency: "gbp" });
    expect(await getWorkspaceCurrency("org1")).toBe("GBP");
  });

  it("falls back to USD when the settings cannot be read or hold an unknown code", async () => {
    org.getOrgSettings.mockRejectedValue(new Error("db down"));
    expect(await getWorkspaceCurrency("org1")).toBe("USD");
    org.getOrgSettings.mockResolvedValue({ currency: "ZZZ" });
    expect(await getWorkspaceCurrency("org1")).toBe("USD");
  });
});

describe("resolveCurrency", () => {
  it("keeps an explicit currency, so multi-currency documents still work, without reading settings", async () => {
    expect(await resolveCurrency("org1", "eur")).toBe("EUR");
    expect(await resolveCurrency("org1", " jpy ")).toBe("JPY");
    expect(org.getOrgSettings).not.toHaveBeenCalled();
  });

  it("uses the workspace currency when none, blank or malformed is given", async () => {
    org.getOrgSettings.mockResolvedValue({ currency: "AUD" });
    expect(await resolveCurrency("org1")).toBe("AUD");
    expect(await resolveCurrency("org1", null)).toBe("AUD");
    expect(await resolveCurrency("org1", "")).toBe("AUD");
    expect(await resolveCurrency("org1", "dollars")).toBe("AUD");
  });
});
