import { beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn<(sql: string, p?: unknown[]) => Promise<unknown[]>>();
vi.mock("@/lib/dsql", () => ({ query: (...a: [string, unknown[]?]) => query(...a) }));
vi.mock("@/lib/table-exists", () => ({ tableExists: vi.fn(async () => true) }));

import { KIND_DEFS, type KindCtx } from "../engine";
import { likePatterns } from "../rank";

const contact = KIND_DEFS.find((d) => d.kind === "contact")!;
const ctx = (q: string): KindCtx => ({ dataId: "org", actorId: "u", q, pats: likePatterns(q), locale: "en", canCrm: true });

beforeEach(() => {
  query.mockReset().mockResolvedValue([]);
});

describe("global search finds a contact by phone digits", () => {
  it("adds a digits-only match however the number was saved", async () => {
    await contact.run(ctx("+1 (555) 010-2030"));
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') LIKE $3");
    expect(params).toEqual(["org", expect.any(Array), "%15550102030%"]);
  });

  it("leaves a name search alone", async () => {
    await contact.run(ctx("Ada Lovelace"));
    const [sql, params] = query.mock.calls[0];
    expect(sql).not.toContain("regexp_replace");
    expect(params).toHaveLength(2);
  });

  it("a short number or a name with a digit in it is not a phone search", async () => {
    await contact.run(ctx("12"));
    await contact.run(ctx("Room 12"));
    for (const [sql] of query.mock.calls) expect(sql).not.toContain("regexp_replace");
  });

  it("only contacts have a phone column to match", async () => {
    await KIND_DEFS.find((d) => d.kind === "lead")!.run(ctx("5550102030"));
    expect(String(query.mock.calls[0][0])).not.toContain("regexp_replace");
  });
});
