import { beforeEach, describe, expect, it, vi } from "vitest";

const st = vi.hoisted(() => ({ calls: [] as Array<{ sql: string; params: unknown[] }>, fail: "" as string, shopEnabled: true }));

const db = vi.hoisted(() => {
  const rows = (sql: string): unknown[] => {
    if (sql.includes("FROM job_postings")) return [{ booking_type_id: "bt-interview" }];
    if (sql.includes("FROM booking_types")) return [
      { id: "bt1", calendar_id: "cal1", slug: "cut", name: "Cut", description: "**Wash** and <b>cut</b>", duration_minutes: 45, price_minor: "4500", currency: "GBP", capacity: 1 },
      { id: "bt-interview", calendar_id: "cal2", slug: "interview", name: "Interview", description: null, duration_minutes: 30, price_minor: null, currency: null, capacity: 1 },
    ];
    if (sql.includes("FROM availability_rules")) return [{ weekday: 1, from_min: 540, to_min: 1020 }];
    if (sql.includes("FROM storefront_products")) return [{ name: "Oil", description: "internal", description_md: "Hair oil", unit_price_minor: 1200, currency: "GBP", image_url: "attachment:att-12345678", track_stock: true, stock_on_hand: 3, stock_reserved: 3 }];
    if (sql.includes("FROM staff_profiles")) return [{ display_name: "Robin Ash", role_title: "Stylist" }];
    if (sql.includes("FROM locations")) return [{ name: "Shop", address: JSON.stringify({ line1: "1 High St", city: "Leeds", postal_code: "LS1", country: "GB" }) }];
    return [];
  };
  const one = (sql: string): unknown => {
    if (sql.includes("FROM organizations")) return { name: "fern's workspace", slug: "fern", settings: JSON.stringify({ business_type: "salon" }) };
    if (sql.includes("FROM business_profile")) return { company_name: "Fern & Co", industry: "Hair", product_desc: "A studio.", geography: "Leeds" };
    if (sql.includes("FROM storefronts")) return { slug: "fern-shop", enabled: st.shopEnabled, intro_md: null };
    return null;
  };
  const run = async (sql: string, params: unknown[] = []) => {
    st.calls.push({ sql, params });
    if (st.fail && sql.includes(st.fail)) throw Object.assign(new Error("boom"), { code: "XX000" });
  };
  return {
    query: vi.fn(async (sql: string, params?: unknown[]) => { await run(sql, params); return rows(sql); }),
    queryOne: vi.fn(async (sql: string, params?: unknown[]) => { await run(sql, params); return one(sql); }),
  };
});
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/branding", () => ({
  getBranding: vi.fn(async () => ({ configured: false, brand_name: "KernelHub", logo_url: null, favicon_url: null, primary_color: "#f97316", accent_color: "#f59e0b", support_email: null })),
  isPlainEmail: (v: unknown) => typeof v === "string",
  isSafeAssetUrl: (v: unknown) => typeof v === "string" && v.startsWith("http"),
}));
vi.mock("@/lib/org-settings", () => ({
  getOrgSettings: vi.fn(async () => ({ locale: "en", currency: "GBP", timezone: "Europe/London" })),
  parseOrgSettings: (raw?: string | null) => (raw ? JSON.parse(raw) : {}),
}));
vi.mock("@/lib/engagement/reviews", () => ({
  listTestimonials: vi.fn(async (_id: string, o: { publishedOnly?: boolean }) => (o.publishedOnly ? [{ author_name: "Sam Porter", rating: 5, quote: "Lovely", contact_id: "c-secret" }] : [])),
  publicAuthorName: (n: string) => `${n.split(" ")[0]} P.`,
}));
vi.mock("@/lib/reputation/reviews", () => ({ publicWall: vi.fn(async () => null) }));
const fund = vi.hoisted(() => ({ publicCampaigns: vi.fn(async () => []) }));
vi.mock("@/lib/fundraising/public", () => fund);
const tax = vi.hoisted(() => ({ value: null as null | { rates: Array<{ id: string; name: string; rate_bp: number }>; rounding: "per_line" } }));
vi.mock("@/lib/money/public-tax", () => ({ publicTax: vi.fn(async () => tax.value), publicServiceTax: vi.fn(async () => tax.value) }));
vi.mock("@/lib/property/public", () => ({ listStayUnits: vi.fn(async () => []), listVacancies: vi.fn(async () => []) }));
vi.mock("@/lib/recruiting/postings", () => ({ listPublicPostings: vi.fn(async () => []) }));
vi.mock("@/lib/storefront/catalog", () => ({ publicImageUrl: (slug: string, ref: string | null) => (ref ? `/api/shop/${slug}/image/${ref.slice(11)}` : null) }));

import { collectBusinessData, plainText } from "../business-data";
import { composeSpec } from "../compose";

beforeEach(() => {
  st.calls = [];
  st.fail = "";
  st.shopEnabled = true;
  tax.value = null;
});

describe("collectBusinessData", () => {
  it("collects public facts and links to the real public pages", async () => {
    const d = await collectBusinessData("owner-1");
    expect(d).toMatchObject({ name: "Fern & Co", orgSlug: "fern", businessType: "salon", area: "Leeds", currency: "GBP" });
    expect(d.services).toEqual([{ slug: "cut", name: "Cut", description: "Wash and cut", durationMinutes: 45, priceMinor: 4500, currency: "GBP", url: "/book/fern/cut" }]);
    expect(d.hours).toEqual([{ weekday: 1, from: "09:00", to: "17:00" }]);
    expect(d.products[0]).toMatchObject({ name: "Oil", description: "Hair oil", inStock: false, imageUrl: "/api/shop/fern-shop/image/att-12345678", url: "/shop/fern-shop" });
    expect(d.contact.addresses).toEqual([{ name: "Shop", address: "1 High St, Leeds, LS1, GB" }]);
    expect(d.reviews).toEqual({ average: 5, count: 1, items: [{ author: "Sam P.", rating: 5, text: "Lovely" }] });
    expect(d.links).toEqual({ booking: "/book/fern/cut", shop: "/shop/fern-shop", reviews: "/reviews/fern" });
    expect(() => composeSpec(d)).not.toThrow();
  });

  it("scopes every query to the workspace and never reads private columns", async () => {
    await collectBusinessData("owner-1");
    expect(st.calls.length).toBeGreaterThan(10);
    for (const { sql, params } of st.calls) {
      expect(params[0], sql).toBe("owner-1");
      expect(sql).toMatch(/(owner_user_id|user_id) = \$1/);
      expect(sql).not.toMatch(/SELECT \*|cost_minor|hourly_rate|pos_pin|organiser_email|organiser_phone|crm_contacts|contact_id|salary/);
      if (sql.includes("staff_profiles")) expect(sql).not.toMatch(/email|phone/);
    }
    expect(st.calls.find((c) => c.sql.includes("FROM locations"))!.sql).toContain("kind = 'store'");
  });

  it("says what a price comes to when tax is added on top", async () => {
    tax.value = { rates: [{ id: "r1", name: "VAT", rate_bp: 2000 }], rounding: "per_line" };
    const d = await collectBusinessData("owner-1");
    expect(d.services[0]).toMatchObject({ priceMinor: 4500, priceWithTaxMinor: 5400 });
    expect(d.products[0]).toMatchObject({ priceMinor: 1200, priceWithTaxMinor: 1440 });
  });

  it("keeps a switched-off shop private", async () => {
    st.shopEnabled = false;
    const d = await collectBusinessData("owner-1");
    expect(d.products).toEqual([]);
    expect(d.links.shop).toBeUndefined();
  });

  it("publishes no services when interview slots cannot be told apart, and survives other failures", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    st.fail = "FROM job_postings";
    const d = await collectBusinessData("owner-1");
    expect(d.services).toEqual([]);
    expect(d.products).toHaveLength(1);
  });

  it("refuses to run without a workspace id", async () => {
    await expect(collectBusinessData("")).rejects.toThrow();
    expect(st.calls).toEqual([]);
  });

  it("strips markdown and markup from descriptions", () => {
    expect(plainText("# Title\n\n- [link](https://x.test) <script>x</script> `code`")).toBe("Title\n\nlink x code");
    expect(plainText("word ".repeat(100), 20)!.length).toBeLessThanOrEqual(20);
    expect(plainText("   ")).toBeNull();
  });
});
