/** The "Business details" screen's route against a real local Postgres, and setup leaving those details alone. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { cleanupDataIds, createTestOrg, describeDb, setScope, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

const request = (path: string, method: string, body?: unknown) =>
  new Request(`http://localhost:3001${path}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { "content-type": "application/json" } });

describeDb("business details", () => {
  let org: TestOrg;

  beforeAll(async () => {
    org = await createTestOrg("details");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });

  it("is saved, read back, and kept when setup runs again", async () => {
    const route = await import("@/app/api/orgs/business/route");
    const details = { description: "Cuts and colour in the old town.", kind: "Barber", area: "Leeds" };

    const saved = await route.PUT(request("/api/orgs/business", "PUT", details) as never);
    expect(saved.status).toBe(200);
    // A second save updates the same record.
    expect((await route.PUT(request("/api/orgs/business", "PUT", details) as never)).status).toBe(200);
    expect(await (await route.GET()).json()).toEqual({ details, canEdit: true });

    const { POST } = await import("@/app/api/onboarding/route");
    const setup = await POST(request("/api/onboarding", "POST", { company_name: org.name, industry: "salon", stage: "Just getting started", team_size: "Just me", geography: "Leeds" }) as never);
    expect(setup.status).toBeLessThan(300);
    // Setup did write (the kind is now its choice), and left the description alone.
    expect((await (await route.GET()).json()).details).toEqual({ ...details, kind: "Hair and beauty" });
    // The wizard sends the country it filled in unasked: the saved town stays.
    for (const geography of ["United States", "Singapore", ""]) {
      expect((await POST(request("/api/onboarding", "POST", { company_name: org.name, industry: "salon", geography }) as never)).status).toBeLessThan(300);
      expect((await (await route.GET()).json()).details.area).toBe("Leeds");
    }
  });

  it("can be read but not changed by someone without settings access", async () => {
    const route = await import("@/app/api/orgs/business/route");
    for (const role of ["manager", "member", "viewer"] as const) {
      setScope(org, { role });
      expect((await route.PUT(request("/api/orgs/business", "PUT", { description: "x", kind: "", area: "" }) as never)).status).toBe(403);
    }
    setScope(org);
  });
});
