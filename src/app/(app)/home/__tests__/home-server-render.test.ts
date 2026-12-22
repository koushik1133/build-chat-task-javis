import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HomeSummary } from "@/lib/home/kpis";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/home" }));

import { HomeDashboard, shownSummaries } from "../home-dashboard";

/** The first summary is now drawn on the server, which must not need a browser or depend on its own clock zone. */

const summary: HomeSummary = {
  generatedAt: "2026-12-22T15:00:00.000Z",
  timezone: "America/New_York",
  currency: "USD",
  kpis: [{ key: "tasks", label: "Open tasks", value: "7", hint: "2 tasks overdue", tone: "warn", href: "/tasks" }],
  needsYou: [{ kind: "approval", id: "a1", title: "Approve: send_email", detail: "Waiting", href: "/approvals", rank: 0 }],
  today: [{ kind: "booking", id: "b1", title: "Cut and colour · Priya", at: "2026-12-22T15:00:00.000Z", detail: "30 min", href: "/calendar" }],
  agents: [{ id: "r1", agent: "Follow-up", status: "done", createdAt: "2026-12-22T14:00:00.000Z", href: "/agents" }],
  cashflow: { currency: "USD", points: [{ weekStart: "2026-12-21", balance: 100000 }, { weekStart: "2026-12-28", balance: 250000 }] },
  demo: { active: false, rows: 0 },
  empty: false,
  businessType: null,
};

const draw = () => renderToString(createElement(HomeDashboard, { firstName: "Sam", initialSummary: summary }));
afterEach(() => {
  vi.unstubAllEnvs();
  shownSummaries.clear();
});

describe("home rendered on the server", () => {
  it("sends the numbers, the day and the approvals in the first HTML", () => {
    const html = draw();
    for (const text of ["Open tasks", "2 tasks overdue", "Approve: send_email", "Cut and colour", "Follow-up"]) expect(html).toContain(text);
  });

  it("leaves browser-shortened money to the browser, which would otherwise disagree with the server", () => {
    const html = draw();
    expect(html).toContain("Cash-flow forecast");
    // The cash-flow balances are 1,000 and 2,500: no spelling of them may be in the server's HTML.
    expect(html).not.toMatch(/\$[0-9][0-9.,]*K?/);
  });

  it("writes times in the workspace's zone, whatever zone the server is in", () => {
    vi.stubEnv("TZ", "UTC");
    const inUtc = draw();
    vi.stubEnv("TZ", "Asia/Kolkata");
    expect(draw()).toBe(inUtc);
    expect(inUtc).toContain("10:00");
    expect(inUtc).toContain("Dec 22");
    // The greeting waits for the visitor's own clock.
    expect(inUtc).toContain("Hello, Sam");
  });

  it("draws nothing from a summary already shown, which the back button can bring again from the router's cache", () => {
    shownSummaries.add(summary.generatedAt);
    const html = draw();
    for (const text of ["Open tasks", "Approve: send_email", "Cut and colour", "Follow-up", "Cash-flow forecast"]) expect(html).not.toContain(text);
  });
});
