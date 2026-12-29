import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.hoisted(() => vi.fn());
const requireScope = vi.hoisted(() => vi.fn());
vi.mock("@/lib/dsql", () => ({ query }));
vi.mock("@/lib/auth/scope", () => ({ requireScope, scopeErrorResponse: () => null }));

import { GET } from "@/app/api/team/assignees/route";

const scope = (areas: string[], over = {}) => ({ dataId: "owner", orgId: "org", userId: "u1", email: "me@shop.test", can: (a: string) => areas.includes(a), ...over });
const members = [
  { id: "m1", user_id: "u1", role: "member", invited_email: "me@shop.test" },
  { id: "m2", user_id: "u2", role: "member", invited_email: "sam@shop.test" },
  { id: "m3", user_id: "u3", role: "member", invited_email: "sam@other.test" },
  { id: "m4", user_id: "u4", role: "member", invited_email: "x@shop.test" },
];

beforeEach(() => {
  query.mockReset().mockImplementation(async (sql: string) => (sql.includes("FROM memberships") ? members : [{ membership_id: "m4", display_name: "Ana Diaz" }]));
});

describe("GET /api/team/assignees", () => {
  it("gives ordinary staff names, never full addresses or roles, and includes the owner", async () => {
    requireScope.mockResolvedValue(scope(["tasks"]));
    const { assignees } = await (await GET()).json();
    expect(assignees).toEqual([
      { userId: "owner", label: "Workspace owner", isSelf: false },
      { userId: "u1", label: "me", isSelf: true },
      { userId: "u2", label: "sam", isSelf: false },
      { userId: "u3", label: "sam (2)", isSelf: false },
      { userId: "u4", label: "Ana Diaz", isSelf: false },
    ]);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("status = 'active'");
    expect(params).toEqual(["org"]);
  });

  it("shows addresses to those who may see the team, and no person for a client workspace's own id", async () => {
    requireScope.mockResolvedValue(scope(["helpdesk", "team"], { dataId: "org" }));
    const { assignees } = await (await GET()).json();
    expect(assignees.map((a: { label: string }) => a.label)).toEqual(["me@shop.test", "sam@shop.test", "sam@other.test", "Ana Diaz"]);
  });

  it("refuses a role that sees neither tasks nor tickets", async () => {
    requireScope.mockResolvedValue(scope(["crm"]));
    expect((await GET()).status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });
});
