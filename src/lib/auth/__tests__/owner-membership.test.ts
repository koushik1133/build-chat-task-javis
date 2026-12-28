/** The owner's own membership is put back when it is missing, without standing in the way of the request. */
import { beforeEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ requireUser: async () => ({ user: { id: "u1", email: "ann@x.io" } }) }));
vi.mock("@/lib/dsql", async (original) => ({ ...(await original<typeof import("@/lib/dsql")>()), query: m.query, queryOne: m.queryOne }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));

import { requireScope } from "@/lib/auth/scope";

const ORG = { id: "org-1", name: "Ann", slug: "ann", owner_user_id: "u1", settings: null, require_two_step: null, grace_until: null, accept_sso: null };
const repairs = () => m.query.mock.calls.filter(([sql]) => String(sql).includes("INSERT INTO memberships"));

beforeEach(() => {
  m.query.mockReset().mockResolvedValue([]);
  m.queryOne.mockReset().mockResolvedValue({ ...ORG, has_owner: false });
});

it("adds it when it is missing, and writes nothing when it is there", async () => {
  expect((await requireScope()).orgId).toBe("org-1");
  expect(repairs().map((c) => c[1])).toEqual([["org-1", "u1"]]);
  m.query.mockClear();
  m.queryOne.mockResolvedValue({ ...ORG, has_owner: true });
  await requireScope();
  expect(repairs()).toHaveLength(0);
});

it("still answers when it cannot be added", async () => {
  m.query.mockRejectedValue(Object.assign(new Error('relation "memberships" does not exist'), { code: "42P01" }));
  expect((await requireScope()).role).toBe("owner");
});

it("does not make someone the owner of a workspace that was not created for them", async () => {
  m.queryOne.mockResolvedValue(null);
  await expect(requireScope()).rejects.toMatchObject({ code: "UNAVAILABLE" });
  expect(repairs()).toHaveLength(0);
});

it("a first request that loses the race uses the workspace the other one made", async () => {
  let made = false;
  m.queryOne.mockImplementation(async () => (made ? ORG : null));
  m.query.mockImplementation(async (sql: string) => {
    if (sql.includes("INSERT INTO organizations") && !made) {
      made = true;
      throw Object.assign(new Error("change conflicts with another transaction (OC000)"), { code: "40001", cause: { code: "40001" } });
    }
    return [];
  });
  expect((await requireScope()).orgId).toBe("org-1");
});
