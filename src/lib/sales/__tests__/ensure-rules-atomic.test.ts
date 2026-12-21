import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ query: vi.fn(), queryOne: vi.fn() }));
vi.mock("@/lib/dsql", () => ({ query: m.query, queryOne: m.queryOne, withRetry: (fn: () => unknown) => fn() }));
vi.mock("@/lib/events/bus", () => ({ emitEvent: vi.fn() }));
vi.mock("@/lib/table-exists", () => ({ tableExists: async () => false }));
vi.mock("../assign", () => ({ assignLead: vi.fn() }));
vi.mock("../settings", () => ({ getScoringSettings: vi.fn(), scoringOrgs: vi.fn() }));

import { ensureRules } from "../scoring";
import { DEFAULT_RULES } from "../types";

beforeEach(() => m.query.mockReset());

describe("ensureRules seeds the starter rules in one statement", () => {
  it("writes the whole set at once, so a scoring run never sees a partial set", async () => {
    m.query.mockResolvedValueOnce([]); // no rules yet
    m.query.mockResolvedValueOnce([]); // the single seeding INSERT
    m.query.mockResolvedValueOnce([]); // final read
    await ensureRules("org-1");
    const inserts = m.query.mock.calls.filter((c) => /INSERT INTO lead_score_rules/.test(String(c[0])));
    expect(inserts).toHaveLength(1);
    const [sql, params] = inserts[0] as [string, unknown[]];
    expect(sql).toMatch(/ON CONFLICT \(id\) DO NOTHING/);
    expect((sql.match(/\(\$\d+(, \$\d+){9}, TRUE\)/g) ?? []).length).toBe(DEFAULT_RULES.length);
    expect(params).toHaveLength(DEFAULT_RULES.length * 10);
    // Deterministic ids: a second first visit cannot double the rules.
    expect(params[0]).toBe("org-1:starter:0");
    expect(params[10]).toBe("org-1:starter:1");
    expect(params[1]).toBe("org-1");
  });

  it("does nothing when rules already exist", async () => {
    m.query.mockResolvedValueOnce([{ id: "r1", ...DEFAULT_RULES[0], active: true }]);
    const rules = await ensureRules("org-1");
    expect(rules).toHaveLength(1);
    expect(m.query).toHaveBeenCalledTimes(1);
  });
});
