import { describe, expect, it } from "vitest";
import { capResults, fuzzyStem, likePatterns, matchScore, normaliseKind, parseSearchQuery, rankItems } from "../rank";

describe("parseSearchQuery", () => {
  it("extracts kind: and in: only", () => {
    const p = parseSearchQuery("kind:orders customer:smith in:billing,crm john");
    expect(p.kinds).toEqual(["order"]);
    expect(p.areas).toEqual(["billing", "crm"]);
    expect(p.text).toBe("customer:smith john");
  });
  it("normalises plurals and aliases", () => {
    expect(normaliseKind("tickets")).toBe("ticket");
    expect(normaliseKind("bills")).toBe("bill");
    expect(normaliseKind("companies")).toBe("company");
  });
  it("drops quote characters so quoted phrases still match", () => {
    expect(parseSearchQuery('"john smith" kind:contacts').text).toBe("john smith");
    expect(parseSearchQuery('kind:"orders"').kinds).toEqual(["order"]);
  });
  it("handles plain text", () => {
    expect(parseSearchQuery("  hello  world ")).toEqual({ text: "hello world", kinds: [], areas: [] });
  });
});

describe("matchScore / ranking", () => {
  it("orders exact > prefix > word-start > substring > typo", () => {
    expect(matchScore("smith", "smith")).toBe(4);
    expect(matchScore("Smithson Ltd", "smith")).toBe(3);
    expect(matchScore("John Smith", "smith")).toBe(2);
    expect(matchScore("Blacksmith", "smith")).toBe(1);
    expect(matchScore("Smith", "smiht")).toBe(0.5);
    expect(matchScore("Jones", "smith")).toBe(0);
  });
  it("uses recency as the tiebreak", () => {
    const a = { kind: "x", id: "a", title: "Acme", subtitle: null, at: "2024-01-01T00:00:00Z" };
    const b = { kind: "x", id: "b", title: "Acme", subtitle: null, at: "2025-01-01T00:00:00Z" };
    const c = { kind: "x", id: "c", title: "Big Acme", subtitle: null, at: "2026-01-01T00:00:00Z" };
    expect(rankItems([a, c, b], "acme").map((i) => i.id)).toEqual(["b", "a", "c"]);
  });
  it("escapes like metacharacters and adds a stem", () => {
    expect(likePatterns("50%_off")[0]).toBe("%50\\%\\_off%");
    expect(likePatterns("smiht")).toEqual(["%smiht%", "%smi%"]);
    expect(fuzzyStem("abcd")).toBeNull();
  });
});

describe("capResults", () => {
  it("limits per kind and total", () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ kind: `k${i % 3}`, id: String(i) }));
    const out = capResults(items);
    expect(out.length).toBe(15);
    expect(out.filter((x) => x.kind === "k0").length).toBe(5);
  });
});

describe("matchScore keeps its pattern between rows", () => {
  /** The same scoring with nothing remembered: the pattern is built for every row. */
  const rebuilt = (haystack: string, needle: string): number => {
    const h = haystack.toLowerCase();
    const n = needle.toLowerCase().trim();
    if (!n) return 0;
    if (h === n) return 4;
    if (h.startsWith(n)) return 3;
    if (new RegExp(`(^|[^a-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(h)) return 2;
    if (h.includes(n)) return 1;
    const stem = fuzzyStem(n);
    return stem && h.includes(stem) ? 0.5 : 0;
  };
  const rows = ["", "Smith & Co", "blacksmith", "a.b (c) [d]* +e?", "INV-0042", "x^y$z|w", "back\\slash {brace}", "Priya Sharma", "sharman", "smi"];
  const needles = ["", "  ", "smi", "Smith", "smiht", "co", ".b", "(c)", "[d]*", "+e?", "y$", "z|w", "\\s", "{br", "0042", "sharma", "a"];

  it("scores every row the same while the search words change back and forth", () => {
    // Rows inside needles is how a result list is ranked; needles inside rows forces a new pattern on every call.
    for (const n of [...needles, ...needles]) for (const h of rows) expect(matchScore(h, n), `${h} / ${n}`).toBe(rebuilt(h, n));
    for (const h of rows) for (const n of needles) expect(matchScore(h, n), `${h} / ${n}`).toBe(rebuilt(h, n));
  });
});
