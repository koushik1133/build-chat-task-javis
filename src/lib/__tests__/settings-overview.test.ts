import { existsSync, readdirSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { APP_NAV } from "@/lib/app-nav";
import { DEFAULT_MATRIX, type Role } from "@/lib/auth/roles";
import { SETTINGS_GROUPS, settingsFor } from "@/lib/settings-overview";

const root = join(process.cwd(), "src/app/(app)/settings");
const hrefs = (role: Role) => settingsFor((area) => DEFAULT_MATRIX[role][area].view).flatMap((g) => g.links.map((l) => l.href));
const listed = SETTINGS_GROUPS.flatMap((g) => g.links.map((l) => l.href));

describe("the Settings page", () => {
  it("exists, and lists every settings screen once", () => {
    expect(existsSync(join(root, "page.tsx"))).toBe(true);
    const screens = readdirSync(root).filter((d) => existsSync(join(root, d, "page.tsx"))).map((d) => `/settings/${d}`);
    expect([...listed].sort()).toEqual(screens.sort());
  });

  it("lists every settings link the menu has", () => {
    for (const item of APP_NAV.filter((i) => i.href.startsWith("/settings/"))) expect(listed).toContain(item.href);
  });

  it("shows owners and admins everything", () => {
    expect(hrefs("owner")).toEqual(listed);
    expect(hrefs("admin")).toEqual(listed);
  });

  it.each(["manager", "member", "viewer"] as const)("shows a %s only what that role can open", (role) => {
    expect(hrefs(role)).toContain("/settings/notifications");
    expect(hrefs(role)).toContain("/settings/security");
    for (const closed of ["/settings/business", "/settings/branding", "/settings/api-keys", "/settings/payments", "/settings/plan", "/settings/integrations"]) {
      expect(hrefs(role)).not.toContain(closed);
    }
  });
});
