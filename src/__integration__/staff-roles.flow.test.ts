/** What each staff role may see and do where a page alone does not decide it. */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { api, cleanupDataIds, createTestOrg, describeDb, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

describeDb("staff roles", () => {
  let org: TestOrg;
  let contactId = "";
  const ann = randomUUID();

  beforeAll(async () => {
    org = await createTestOrg("staff-roles");
    setScope(org);
    const contacts = await import("@/app/api/crm/contacts/route");
    const c = await api<{ contact: { id: string } }>(contacts.POST, "/api/crm/contacts", { method: "POST", json: { full_name: "Role Customer" }, expect: [200, 201] });
    contactId = c.body.contact.id;
  });
  afterAll(async () => { await cleanupDataIds([org.dataId]); });

  it("gives the assistant only what the person asking may open", async () => {
    const { planCopilot } = await import("@/lib/copilot/copilot");
    const { DEFAULT_MATRIX } = await import("@/lib/auth/roles");
    const member = (area: keyof (typeof DEFAULT_MATRIX)["member"], edit = false) => DEFAULT_MATRIX.member[area][edit ? "edit" : "view"];

    const settings = await planCopilot(org.dataId, { module: "settings" }, member);
    expect(settings.system).toContain("No snapshot");
    const reports = await planCopilot(org.dataId, { module: "reports" }, member);
    expect(reports.system).toContain("No snapshot");
    const workforce = await planCopilot(org.dataId, { module: "workforce" }, member);
    expect(workforce.tools.filter((t) => t.module === "workforce")).toEqual([]);
    // Members may read billing, not change it, so no billing action can be queued for approval in their name.
    const billing = await planCopilot(org.dataId, { module: "billing" }, member);
    expect(billing.system).not.toContain("No snapshot");
    expect(billing.tools.some((t) => t.module === "billing" && t.scope === "read")).toBe(true);
    expect(billing.tools.filter((t) => t.module === "billing" && t.scope === "write")).toEqual([]);
    // The owner keeps everything.
    const owner = await planCopilot(org.dataId, { module: "workforce" }, () => true);
    expect(owner.tools.some((t) => t.module === "workforce")).toBe(true);
  });

  it("keeps loyalty points, customer portal links and the accounting export with billing", async () => {
    const accounts = await import("@/app/api/engagement/loyalty/accounts/route");
    const program = await import("@/app/api/engagement/loyalty/route");
    const portal = await import("@/app/api/crm/contacts/[id]/portal-link/route");
    const accounting = await import("@/app/api/export/accounting/route");
    setScope(org, { role: "member", userId: ann });
    await api(accounts.POST, "/api/engagement/loyalty/accounts", { method: "POST", json: { contact_id: contactId, points: 5000, note: "gift" }, expect: 403 });
    await api(program.PATCH, "/api/engagement/loyalty", { method: "PATCH", json: { enabled: true }, expect: 403 });
    await api(program.GET, "/api/engagement/loyalty", { expect: 200 });
    await api(portal.POST, `/api/crm/contacts/${contactId}/portal-link`, { method: "POST", params: { id: contactId }, expect: 403 });
    setScope(org, { role: "manager", userId: ann, can: (area) => area === "reports" });
    await api(accounting.GET, "/api/export/accounting?entity=invoices", { expect: 403 });
    setScope(org);
    await api(portal.POST, `/api/crm/contacts/${contactId}/portal-link`, { method: "POST", params: { id: contactId }, expect: 200 });
    expect(await sqlOne(`SELECT 1 AS ok FROM audit_log WHERE user_id = $1 AND entity = 'portal_link'`, [org.dataId])).not.toBeNull();
  });

  it("shows and clears only a person's own and everyone's notifications", async () => {
    const outbox = await import("@/app/api/notifications/outbox/route");
    const add = (subject: string, member?: string) => sql(
      `INSERT INTO notification_outbox (id, user_id, channel, recipient, subject, body, data, status) VALUES ($1, $2, 'in_app', 'x', $3, 'b', $4, 'sent')`,
      [randomUUID(), org.dataId, subject, member ? JSON.stringify({ member_user_id: member }) : null]);
    await add("For everyone");
    await add("For Ann", ann);
    await add("For the owner", org.userId);
    setScope(org, { role: "member", userId: ann });
    const seen = await api<{ notifications: Array<{ title: string }>; unread: number }>(outbox.GET, "/api/notifications/outbox?unread=1", { expect: 200 });
    expect(seen.body.notifications.map((n) => n.title).sort()).toEqual(["For Ann", "For everyone"]);
    expect(seen.body.unread).toBe(2);
    const others = (await sqlOne<{ id: string }>(`SELECT id FROM notification_outbox WHERE user_id = $1 AND subject = 'For the owner'`, [org.dataId]))!.id;
    await api(outbox.PATCH, "/api/notifications/outbox", { method: "PATCH", json: { ids: [others] }, expect: 200 });
    await api(outbox.PATCH, "/api/notifications/outbox", { method: "PATCH", json: { all: true }, expect: 200 });
    const left = await sql<{ subject: string }>(`SELECT subject FROM notification_outbox WHERE user_id = $1 AND read_at IS NULL AND subject LIKE 'For %'`, [org.dataId]);
    expect(left.map((r) => r.subject)).toEqual(["For the owner"]);
  });

  it("hides pay from people without the books", async () => {
    const staff = await import("@/app/api/workforce/staff/route");
    const one = await import("@/app/api/workforce/staff/[id]/route");
    setScope(org);
    const made = await api<{ staff: { id: string } }>(staff.POST, "/api/workforce/staff", { method: "POST", json: { display_name: "Pat", hourly_rate_minor: 4200 }, expect: 201 });
    const id = made.body.staff.id;
    const rate = async () => [
      (await api<{ staff: Array<{ hourly_rate_minor: number | null }> }>(staff.GET, "/api/workforce/staff", { expect: 200 })).body.staff[0].hourly_rate_minor,
      (await api<{ staff: { hourly_rate_minor: number | null } }>(one.GET, `/api/workforce/staff/${id}`, { params: { id }, expect: 200 })).body.staff.hourly_rate_minor,
    ];
    expect(await rate()).toEqual([4200, 4200]);
    setScope(org, { role: "manager", userId: ann, can: (area) => area === "team" });
    expect(await rate()).toEqual([null, null]);
  });

  it("does not let a provisioning token make admins", async () => {
    const { createScimUser, patchScimGroup, replaceScimUser } = await import("@/lib/scim/users");
    const ctx = { orgId: org.orgId, dataId: org.dataId, orgName: org.name } as Parameters<typeof createScimUser>[0];
    const email = `scim-${randomUUID().slice(0, 8)}@example.test`;
    await expect(createScimUser(ctx, { userName: email, roles: [{ value: "admin" }] }, "http://x")).rejects.toThrow(/Admins cannot/);
    const user = await createScimUser(ctx, { userName: email }, "http://x");
    await expect(replaceScimUser(ctx, user.id, { userName: email, roles: [{ value: "admin" }] }, "http://x")).rejects.toThrow(/Admins cannot/);
    await expect(patchScimGroup(ctx, "role:admin", { add: [user.id], remove: [], replace: null }, "http://x")).rejects.toThrow(/Admins cannot/);
    expect(await sqlOne(`SELECT role FROM memberships WHERE id = $1`, [user.id])).toEqual({ role: "member" });
  });

  it("leaving a provisioning group never gives more access, and only counts for people in that group", async () => {
    const { patchScimGroup } = await import("@/lib/scim/users");
    const ctx = { orgId: org.orgId, dataId: org.dataId, orgName: org.name } as Parameters<typeof patchScimGroup>[0];
    const person = async (role: string) => {
      const id = randomUUID();
      await sql(`INSERT INTO memberships (id, org_id, user_id, role, status, invited_email, accepted_at) VALUES ($1, $2, $3, $4, 'active', $5, NOW())`, [id, org.orgId, randomUUID(), role, `${id.slice(0, 8)}@example.test`]);
      return id;
    };
    const roleOf = async (id: string) => (await sqlOne<{ role: string }>(`SELECT role FROM memberships WHERE id = $1`, [id]))?.role;
    const change = (role: string, c: { add?: string[]; remove?: string[]; replace?: string[] }) => patchScimGroup(ctx, `role:${role}`, { add: c.add ?? [], remove: c.remove ?? [], replace: c.replace ?? null }, "http://x");

    // Downgraded in the identity provider: added to viewers first, then taken out of managers.
    const downgraded = await person("manager");
    await change("viewer", { add: [downgraded] });
    await change("manager", { remove: [downgraded] });
    expect(await roleOf(downgraded)).toBe("viewer");
    await change("viewer", { remove: [downgraded] });
    expect(await roleOf(downgraded)).toBe("viewer");
    await change("viewer", { replace: [] });
    expect(await roleOf(downgraded)).toBe("viewer");

    const admin = await person("admin");
    await change("member", { remove: [admin] });
    expect(await roleOf(admin)).toBe("admin");

    const [one, two] = [await person("manager"), await person("manager")];
    await change("manager", { remove: [one] });
    expect(await roleOf(one)).toBe("member");
    await change("manager", { replace: [] });
    expect(await roleOf(two)).toBe("member");
  });

  it("invites people added as inactive only once they are switched on", async () => {
    const { createScimUser, getScimUser, patchScimUser, replaceScimUser } = await import("@/lib/scim/users");
    const ctx = { orgId: org.orgId, dataId: org.dataId, orgName: org.name } as Parameters<typeof createScimUser>[0];
    const invites = (email: string) => sql<{ body: string }>(`SELECT body FROM notification_outbox WHERE user_id = $1 AND recipient = $2`, [org.dataId, email]);
    const row = (id: string) => sqlOne<{ status: string; invite_token_hash: string | null }>(`SELECT status, invite_token_hash FROM memberships WHERE id = $1`, [id]);

    const later = `later-${randomUUID().slice(0, 8)}@example.test`;
    const staged = await createScimUser(ctx, { userName: later, active: false }, "http://x");
    expect(staged.active).toBe(false);
    expect(await row(staged.id)).toEqual({ status: "removed", invite_token_hash: null });
    expect(await invites(later)).toHaveLength(0);
    // Identity providers read the person before switching them on.
    expect(await getScimUser(ctx, staged.id, "http://x")).toMatchObject({ id: staged.id, userName: later, active: false });
    // A profile update that does not mention `active` leaves them switched off.
    expect((await replaceScimUser(ctx, staged.id, { userName: later }, "http://x"))?.active).toBe(false);
    expect(await invites(later)).toHaveLength(0);

    expect((await patchScimUser(ctx, staged.id, [{ op: "replace", path: "active", value: true }], "http://x"))?.active).toBe(true);
    const on = await row(staged.id);
    expect(on?.status).toBe("invited");
    const sent = await invites(later);
    expect(sent).toHaveLength(1);
    const token = /\/invite\/([a-f0-9]{64})/.exec(sent[0].body)![1];
    expect(createHash("sha256").update(token).digest("hex")).toBe(on?.invite_token_hash);

    const now = `now-${randomUUID().slice(0, 8)}@example.test`;
    await createScimUser(ctx, { userName: now, active: true }, "http://x");
    expect(await invites(now)).toHaveLength(1);
  });
});
