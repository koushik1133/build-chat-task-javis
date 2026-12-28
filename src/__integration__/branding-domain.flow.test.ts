/** Custom domains are not built: none can be set, a saved one is kept, and it can be removed. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

type Body = { error?: string; branding: { custom_domain: string | null; brand_name: string } };

describeDb("branding: custom domain", () => {
  let org: TestOrg;
  const patch = async (json: Record<string, unknown>, expected: number) => {
    const r = await import("@/app/api/orgs/branding/route");
    return (await api<Body>(r.PATCH, "/api/orgs/branding", { method: "PATCH", json, expect: expected })).body;
  };
  beforeAll(async () => {
    org = await createTestOrg("branding-domain");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  it("refuses a new one, keeps a saved one and lets it be removed", async () => {
    const { updateBranding, getBranding } = await import("@/lib/branding");
    expect((await patch({ brand_name: "Nope", custom_domain: "app.example.com" }, 400)).error).toBe("custom_domain_unavailable");
    expect((await getBranding(org.dataId)).brand_name).not.toBe("Nope");

    await updateBranding(org.dataId, { custom_domain: "old.example.com" });
    expect((await patch({ brand_name: "Acme" }, 200)).branding).toMatchObject({ brand_name: "Acme", custom_domain: "old.example.com" });
    expect((await patch({ brand_name: "Acme 2", custom_domain: "old.example.com" }, 200)).branding).toMatchObject({ brand_name: "Acme 2", custom_domain: "old.example.com" });
    await patch({ custom_domain: "new.example.com" }, 400);
    expect((await getBranding(org.dataId)).custom_domain).toBe("old.example.com");
    expect((await patch({ custom_domain: null }, 200)).branding.custom_domain).toBeNull();
  });
});
