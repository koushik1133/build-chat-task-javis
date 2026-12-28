import { describe, expect, it } from "vitest";
import { APP_NAV } from "@/lib/app-nav";
import { activeNavHref } from "@/lib/nav/active";

const hrefs = APP_NAV.map((i) => i.href);

describe("activeNavHref", () => {
  it("picks the most exact entry only", () => {
    expect(activeNavHref("/agents/swarms", hrefs)).toBe("/agents/swarms");
    expect(activeNavHref("/agents/abc", hrefs)).toBe("/agents");
    expect(activeNavHref("/agency/clients", hrefs)).toBe("/agency/clients");
    expect(activeNavHref("/nowhere", hrefs)).toBeNull();
    expect(activeNavHref("/crmx", hrefs)).toBeNull();
  });
  it("lists every page once", () => {
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});
