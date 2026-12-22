/** A device signed out from the device list, moving to Home inside the app, lands on the sign-in page. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ getServerSession: vi.fn(), getSessionGate: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ getServerSession: m.getServerSession, getSessionGate: m.getSessionGate }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));
vi.mock("@/lib/home/first-summary", () => ({ firstHomeSummary: async () => null }));
vi.mock("../home-dashboard", () => ({ HomeDashboard: () => null }));
vi.mock("@/components/reports/your-dashboard-link", () => ({ YourDashboardLink: () => null }));

import HomePage from "../page";

beforeEach(() => {
  m.getServerSession.mockReset().mockResolvedValue(null);
  m.getSessionGate.mockReset().mockResolvedValue("ok");
});

describe("Home after this device was signed out elsewhere", () => {
  it("goes to the sign-in page", async () => {
    m.getSessionGate.mockResolvedValue("revoked");
    await expect(HomePage()).rejects.toThrow("redirect:/login?signed_out=1");
  });

  it("leaves a signed-in person, and every other state, on the page", async () => {
    m.getServerSession.mockResolvedValue({ user: { id: "u1", email: "a@b.test" } });
    await expect(HomePage()).resolves.toBeTruthy();
    expect(m.getSessionGate).not.toHaveBeenCalled();
    m.getServerSession.mockResolvedValue(null);
    for (const gate of ["signed_out", "challenge", "ok"]) {
      m.getSessionGate.mockResolvedValue(gate);
      await expect(HomePage()).resolves.toBeTruthy();
    }
  });
});
