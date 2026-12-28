/** The business name typed in setup is the name customers see on quotes, receipts, emails and public pages. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));

describeDb("business name from setup", () => {
  let org: TestOrg;
  let other: TestOrg;
  beforeAll(async () => {
    org = await createTestOrg("name");
    other = await createTestOrg("name-other");
  });
  afterAll(() => cleanupDataIds([org.dataId, other.dataId]));

  it("becomes the name of that workspace only, and follows a later change", async () => {
    const { POST } = await import("@/app/api/onboarding/route");
    const { getCustomerBranding } = await import("@/lib/branding");
    const name = async (o: TestOrg) => (await sqlOne<{ name: string }>(`SELECT name FROM organizations WHERE id = $1`, [o.orgId]))?.name;
    setScope(org);
    for (const company_name of ["Corner Shop", "Corner Shop & Sons"]) {
      const res = await POST(new Request("http://localhost/api/onboarding", { method: "POST", body: JSON.stringify({ company_name }) }));
      expect(res.status).toBe(200);
      expect(await name(org)).toBe(company_name);
    }
    expect((await getCustomerBranding(org.dataId)).brand_name).toBe("Corner Shop & Sons");
    expect(await name(other)).toBe(other.name);
  });
});
