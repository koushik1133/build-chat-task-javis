import { beforeEach, describe, expect, it, vi } from "vitest";
import { takeServerSummary, type HomeSummary } from "../kpis";

const m = vi.hoisted(() => ({ requireScope: vi.fn(), buildHomeSummary: vi.fn(), getSessionGate: vi.fn(), redirect: vi.fn() }));
vi.mock("@/lib/auth/scope", () => ({ requireScope: m.requireScope }));
vi.mock("../summary", () => ({ buildHomeSummary: m.buildHomeSummary }));
vi.mock("@/lib/supabase/server", () => ({ getSessionGate: m.getSessionGate }));
vi.mock("next/navigation", () => ({ redirect: m.redirect }));

import { firstHomeSummary } from "../first-summary";

beforeEach(() => {
  m.requireScope.mockReset();
  m.buildHomeSummary.mockReset();
  m.getSessionGate.mockReset().mockResolvedValue("ok");
  m.redirect.mockReset().mockImplementation((to: string) => {
    throw new Error(`redirect:${to}`);
  });
});

describe("home's first summary", () => {
  it("is built for the workspace and role the caller is scoped to", async () => {
    m.requireScope.mockResolvedValue({ dataId: "org-data", userId: "member-1", can: (area: string) => area === "tasks" });
    m.buildHomeSummary.mockResolvedValue({ generatedAt: "now" });
    expect(await firstHomeSummary()).toEqual({ generatedAt: "now" });
    const [scope] = m.buildHomeSummary.mock.calls[0];
    expect(scope).toMatchObject({ dataId: "org-data", userId: "member-1" });
    expect(scope.can("tasks")).toBe(true);
    expect(scope.can("billing")).toBe(false);
  });

  it.each(["UNAUTHORIZED", "TWO_STEP", "FORBIDDEN"])("reads nothing when the scope is refused (%s)", async (code) => {
    m.requireScope.mockRejectedValue(new Error(code));
    expect(await firstHomeSummary()).toBeNull();
    expect(m.buildHomeSummary).not.toHaveBeenCalled();
  });

  it("sends a device that was signed out from another one to the sign-in page", async () => {
    m.getSessionGate.mockResolvedValue("revoked");
    await expect(firstHomeSummary()).rejects.toThrow("redirect:/login?signed_out=1");
    expect(m.requireScope).not.toHaveBeenCalled();
  });

  it("is used once: the same one coming back from the router's cache is read again", () => {
    const shown = new Set<string>();
    const summary = { generatedAt: "2026-12-22T10:00:00.000Z" } as HomeSummary;
    expect(takeServerSummary(summary, shown)).toBe(true);
    expect(takeServerSummary(summary, shown)).toBe(false);
    expect(takeServerSummary({ ...summary, generatedAt: "2026-12-22T10:05:00.000Z" }, shown)).toBe(true);
    expect(takeServerSummary(null, shown)).toBe(false);
  });
});
