import { describe, expect, it, vi } from "vitest";
import { applyAiDraft, composeSpec } from "../compose";
import { emptyBusinessData } from "../data-types";
import { applyInstruction } from "../edit";
import { renderSite } from "../render";
import { ART_DIRECTION_IDS, LIMITS } from "../spec";
import { keepWidget, needsScripts } from "../store";
import { splitSentences } from "../text";

vi.mock("@/lib/dsql", () => ({ query: vi.fn(), queryOne: vi.fn() }));

const plain = (over: Parameters<typeof emptyBusinessData>[0] = {}) =>
  emptyBusinessData({ name: "Pipe Works", description: "We fix leaks. Fast and careful work across town.", ...over });
const render = (data: ReturnType<typeof plain>, spec = composeSpec(data)) => renderSite(spec, data, { appOrigin: "https://app.example", siteId: "abc", mode: "hosted" });

describe("saved details the site cannot use as they are", () => {
  // Each of these used to stop the site being made at all.
  it.each([
    ["a description that is one full stop", { description: "." }],
    ["a description that starts with dots", { description: "... we cut hair" }],
    ["an email with two dots in a row", { contact: { email: "a..b@example.com", addresses: [] } }],
    ["a very long email", { contact: { email: `${"a".repeat(200)}@example.com`, addresses: [] } }],
  ])("still builds a site from %s", (_name, over) => {
    for (const artDirection of ART_DIRECTION_IDS) expect(() => composeSpec(plain(over), { artDirection })).not.toThrow();
  });

  it("leaves off an address it cannot use and keeps a good one", () => {
    expect(composeSpec(plain({ contact: { email: "a..b@example.com", addresses: [] } })).contact.email).toBeUndefined();
    expect(composeSpec(plain({ contact: { email: "hi@example.com", addresses: [] } })).contact.email).toBe("hi@example.com");
  });
});

describe("sentences", () => {
  it("keeps prices, abbreviations and addresses whole", () => {
    expect(splitSentences("Coffee from £2.50 a cup. Visit St. Mary's Road! See example.com today")).toEqual([
      "Coffee from £2.50 a cup.",
      "Visit St. Mary's Road!",
      "See example.com today",
    ]);
  });
});

describe("what a model or a chat message cannot do", () => {
  it("gives a page one opening, however many are sent", () => {
    const data = plain();
    const hero = (n: number) => ({ type: "hero", id: `hero${n}`, heading: `H${n}` });
    const { spec } = applyAiDraft(composeSpec(data), { pages: [{ sections: [hero(1), hero(2), hero(3)] }] }, data);
    expect(spec.pages.flatMap((p) => p.sections).filter((s) => s.type === "hero")).toHaveLength(1);
    expect(render(data, spec).match(/<h1/g)).toHaveLength(1);
  });

  it("keeps a full-length reply that left out the opening", () => {
    const data = plain();
    const sections = Array.from({ length: LIMITS.sections }, (_, i) => ({ type: "text", heading: `Part ${i}`, body: "Words about the work." }));
    const result = applyAiDraft(composeSpec(data), { pages: [{ sections }] }, data);
    expect(result.changed).toBe(true);
    expect(result.spec.pages[0].sections[0].type).toBe("hero");
    expect(result.spec.pages[0].sections).toHaveLength(LIMITS.sections);
  });

  it("says why an unusable email was not set", () => {
    const data = plain();
    const result = applyInstruction(composeSpec(data), "change the email to a..b@example.com", data);
    expect(result.changed).toBe(false);
    expect(result.notes.join(" ")).toMatch(/email address cannot be used/);
  });
});

describe("the stored page", () => {
  it("does not allow script because the business wrote something that looks like a handler", () => {
    const text = `Call us"><img src=x onerror=alert(1)> today`;
    expect(needsScripts(render(plain({ name: text, description: text })))).toBe(false);
    expect(needsScripts(`<!doctype html><body><button onclick="go('a')">x</button>`)).toBe(true);
    expect(needsScripts(`<!doctype html><body><img src="a.png" onload=go()>`)).toBe(true);
  });

  it("follows the current chat widget setting when an older version is drawn", () => {
    const tag = `<script async src="http://localhost:3000/api/widget.js" data-site="abc"></script>`;
    expect(keepWidget(`<body>now</body>`, `<body>old${tag}</body>`, "abc")).toBe("<body>old</body>");
    expect(keepWidget(`<body>${tag}</body>`, `<body>new</body>`, "abc")).toContain('data-site="abc"');
    expect(keepWidget(null, `<body>old${tag}</body>`, "abc")).toContain(tag);
  });
});
