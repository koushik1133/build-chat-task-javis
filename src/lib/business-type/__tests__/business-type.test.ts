import { describe, expect, it } from "vitest";
import { BUSINESS_TYPE_IDS, BUSINESS_TYPES, DEFAULT_HOME_LAYOUT, getBusinessType, homeLayoutFor, isBusinessTypeId, orderKpis, setupDefaultsFor } from "../index";
import { NAV_GROUPS, NAV_AREA_BY_HREF } from "@/lib/app-nav";
import { getPack } from "@/lib/records/packs";
import { buildMenu, YOUR_TOOLS_TITLE } from "@/lib/nav/menu";

const ALL_HREFS = new Set(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href)));

describe("business types", () => {
  it("offers the nine choices", () => {
    expect([...BUSINESS_TYPE_IDS]).toEqual(["retail", "restaurant", "salon", "fitness", "trades", "events", "school", "nonprofit", "other"]);
    expect(isBusinessTypeId("salon")).toBe(true);
    expect(isBusinessTypeId("healthcare")).toBe(false);
    expect(getBusinessType("nope")).toBeNull();
  });

  it("each type points at a real starter pack, real menu pages and real Home links", () => {
    for (const t of Object.values(BUSINESS_TYPES)) {
      if (t.pack) expect(getPack(t.pack), `${t.id} pack`).toBeDefined();
      for (const h of t.menu) expect(ALL_HREFS.has(h), `${t.id} menu ${h}`).toBe(true);
      expect(new Set(t.menu).size, `${t.id} menu has no repeats`).toBe(t.menu.length);
      for (const a of [t.home.primary, ...t.home.quickActions]) expect(a.href.startsWith("/"), `${t.id} ${a.href}`).toBe(true);
      expect(t.home.quickActions.length).toBeGreaterThanOrEqual(3);
    }
  });

  it("pre-selects the modules and defaults that fit", () => {
    expect(BUSINESS_TYPES.retail.defaults).toMatchObject({ till: true, stock: true, booking: false });
    expect(BUSINESS_TYPES.retail.modules.inventory).toBe(true);
    expect(BUSINESS_TYPES.salon.defaults).toMatchObject({ booking: true, till: true, memberships: true });
    expect(BUSINESS_TYPES.salon.modules.booking).toBe(true);
    expect(BUSINESS_TYPES.fitness.defaults).toMatchObject({ booking: true, memberships: true });
    expect(BUSINESS_TYPES.trades.defaults).toMatchObject({ jobs: true, stock: true });
    expect(BUSINESS_TYPES.restaurant.defaults).toMatchObject({ booking: true, till: true, stock: true });
    expect(setupDefaultsFor("retail")?.pack).toBe("retail");
    expect(setupDefaultsFor("other")).toEqual({ pack: null, modules: { booking: false, invoicing: true, helpdesk: false, inventory: false, voice_mail: false } });
    expect(setupDefaultsFor("zzz")).toBeNull();
  });

  it("Home leads with the till for a shop and bookings for a salon; unknown types get the old Home", () => {
    expect(homeLayoutFor("retail").primary.label).toBe("New sale");
    expect(homeLayoutFor("salon").primary.href).toBe("/calendar");
    expect(homeLayoutFor(null)).toBe(DEFAULT_HOME_LAYOUT);
    expect(homeLayoutFor("other")).toBe(DEFAULT_HOME_LAYOUT);
    expect(DEFAULT_HOME_LAYOUT.primary.label).toBe("New quote");
  });

  it("a school and a charity get their own starter records, menu and Home", () => {
    expect(setupDefaultsFor("school")?.pack).toBe("education");
    expect(setupDefaultsFor("nonprofit")?.pack).toBe("nonprofit");
    expect(homeLayoutFor("school").primary.href).toBe("/calendar");
    expect(homeLayoutFor("nonprofit").primary.href).toBe("/fundraising");
    const first = (businessType: string) => buildMenu(NAV_GROUPS, { businessType, showAll: false }).groups[0].items.map((i) => i.href);
    expect(first("school").slice(0, 2)).toEqual(["/calendar", "/learning"]);
    expect(first("nonprofit").slice(0, 2)).toEqual(["/fundraising", "/crm"]);
  });

  it("puts the numbers a type cares about first and keeps the rest in order", () => {
    const tiles = [{ key: "quotes" }, { key: "revenue" }, { key: "tasks" }, { key: "takings" }, { key: "inbox" }];
    expect(orderKpis(tiles, ["takings", "revenue"]).map((t) => t.key)).toEqual(["takings", "revenue", "quotes", "tasks", "inbox"]);
    expect(orderKpis(tiles, []).map((t) => t.key)).toEqual(tiles.map((t) => t.key));
  });
});

describe("the menu", () => {
  const hrefs = (groups: ReturnType<typeof buildMenu>["groups"]) => groups.flatMap((g) => g.items.map((i) => i.href));

  it("with no type chosen, nothing changes", () => {
    const m = buildMenu(NAV_GROUPS, { businessType: null, showAll: false });
    expect(m.focused).toBe(false);
    expect(m.canToggle).toBe(false);
    expect(hrefs(m.groups)).toEqual(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href)));
    expect(buildMenu(NAV_GROUPS, { businessType: "other", showAll: false }).canToggle).toBe(false);
  });

  it("a shop's menu leads with the till and stock, and tucks the rest away behind show all", () => {
    const m = buildMenu(NAV_GROUPS, { businessType: "retail", showAll: false, activeHref: "/home" });
    expect(m.focused).toBe(true);
    expect(m.groups[0].title).toBe(YOUR_TOOLS_TITLE);
    expect(m.groups[0].items.slice(0, 3).map((i) => i.href)).toEqual(["/pos", "/inventory", "/orders"]);
    expect(hrefs(m.groups)).not.toContain("/fundraising");
    expect(m.groups.map((g) => g.title)).toContain("Settings");
    expect(m.hiddenCount).toBeGreaterThan(30);
    expect(m.canToggle).toBe(true);
  });

  it("show all brings every page back, with the type's tools on top and no link listed twice", () => {
    const m = buildMenu(NAV_GROUPS, { businessType: "retail", showAll: true });
    const all = hrefs(m.groups);
    expect(m.groups[0].title).toBe(YOUR_TOOLS_TITLE);
    expect(new Set(all).size).toBe(all.length);
    expect([...ALL_HREFS].every((h) => all.includes(h))).toBe(true);
    expect(m.focused).toBe(false);
    expect(m.hiddenCount).toBe(0);
  });

  it("the page you are on stays listed even if the short menu would drop it", () => {
    const m = buildMenu(NAV_GROUPS, { businessType: "retail", showAll: false, activeHref: "/fundraising" });
    expect(hrefs(m.groups)).toContain("/fundraising");
  });

  it("never lists a page the role cannot open, with or without a type", () => {
    const can = (area: string) => area !== "books" && area !== "settings" && area !== "team";
    for (const businessType of [null, "retail"]) for (const showAll of [true, false]) {
      const list = hrefs(buildMenu(NAV_GROUPS, { businessType, showAll, can: can as never }).groups);
      expect(list, `${businessType}/${showAll}`).not.toContain("/books");
      expect(list).not.toContain("/settings/team");
      for (const h of ["/settings/ai", "/settings/api-keys", "/settings/import"]) expect(list).not.toContain(h);
    }
  });

  it("a staff member sees no Books or Settings by default, a manager sees Books but not Settings", async () => {
    const { DEFAULT_MATRIX } = await import("@/lib/auth/roles");
    const canFor = (role: "member" | "manager") => (area: keyof typeof DEFAULT_MATRIX.member) => DEFAULT_MATRIX[role][area].view;
    const member = hrefs(buildMenu(NAV_GROUPS, { businessType: null, showAll: true, can: canFor("member") }).groups);
    expect(member).not.toContain("/books");
    expect(member).not.toContain("/reports");
    expect(member).toContain("/pos");
    expect(member).toContain("/billing");
    const manager = hrefs(buildMenu(NAV_GROUPS, { businessType: null, showAll: true, can: canFor("manager") }).groups);
    expect(manager).toContain("/books");
    expect(manager).not.toContain("/settings/ai");
    expect(manager).toContain("/settings/team");
  });

  it("keeps the pages a person needs for themselves", async () => {
    const { DEFAULT_MATRIX } = await import("@/lib/auth/roles");
    const canFor = (role: "member" | "viewer") => (area: keyof typeof DEFAULT_MATRIX.member) => DEFAULT_MATRIX[role][area].view;
    // Security holds each person's own two step sign in and signed-in devices; website widgets go by website access.
    for (const role of ["member", "viewer"] as const) {
      const links = hrefs(buildMenu(NAV_GROUPS, { businessType: null, showAll: true, can: canFor(role) }).groups);
      expect(links).toContain("/settings/security");
      expect(links).toContain("/settings/widgets");
    }
  });

  it("every area named in the menu table is a real permission area", async () => {
    const { AREAS } = await import("@/lib/auth/roles");
    for (const [href, area] of Object.entries(NAV_AREA_BY_HREF)) {
      expect(AREAS, href).toContain(area);
      expect(ALL_HREFS.has(href), href).toBe(true);
    }
  });
});
