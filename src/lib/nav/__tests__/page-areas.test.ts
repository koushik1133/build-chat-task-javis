import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { insightTabs, pageRule } from "@/lib/nav/page-areas";
import { DEFAULT_MATRIX, type Area, type Role } from "@/lib/auth/roles";
import { areaForHref } from "@/lib/search/pages";

vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => undefined, push: () => undefined }), usePathname: () => "/" }));

const canAs = (role: Role) => (area: Area) => DEFAULT_MATRIX[role][area].view;
const blocked = (role: Role, path: string) => {
  const rule = pageRule(path);
  return rule !== null && !canAs(role)(rule.area);
};

describe("pages a role may not open", () => {
  it("keeps the setup wizard and Connections from members and viewers", () => {
    for (const path of ["/onboarding", "/settings/integrations"]) {
      for (const role of ["member", "viewer", "manager"] as const) expect(blocked(role, path), `${role} ${path}`).toBe(true);
      for (const role of ["owner", "admin"] as const) expect(blocked(role, path), `${role} ${path}`).toBe(false);
    }
    expect(areaForHref("/onboarding")).toBe("settings");
  });

  it("names the page it refused", () => {
    expect(pageRule("/onboarding")?.title).toBe("Set up your workspace");
    expect(pageRule("/settings/integrations")?.title).toBe("Connections");
    expect(pageRule("/analytics")?.title).toBe("Data Analysis");
    expect(pageRule("/home")).toBeNull();
  });

  it("offers only the Insights tools a role can read", () => {
    expect(insightTabs(canAs("owner"))).toEqual(["cashflow", "capacity", "pricing"]);
    expect(insightTabs(canAs("member"))).toEqual(["pricing"]);
    expect(insightTabs(() => false)).toEqual([]);
  });

  it("gives the refusal a heading", async () => {
    const { NoAccess } = await import("@/components/no-access");
    const html = renderToStaticMarkup(createElement(NoAccess, { title: "Connections" }));
    expect(html).toContain("<h1");
    expect(html).toContain("Connections");
    expect(html).toContain("Your role cannot open this page");
  });

  it("hides add buttons while the role can only look", () => {
    const css = readFileSync("src/app/globals.css", "utf8");
    expect(css).toContain('[data-view-only] :is(button, a):has(> svg[class*="lucide-"][class*="plus"])');
    expect(css).toContain("[data-view-only] [data-creates]");
  });
});
