import { beforeEach, describe, expect, it, vi } from "vitest";

const llm = vi.hoisted(() => ({ configured: vi.fn(() => true), complete: vi.fn<(...a: unknown[]) => Promise<string>>() }));
vi.mock("@/lib/llm", () => ({ isLlmConfigured: llm.configured }));
vi.mock("@/lib/llm/metering", () => ({ meteredComplete: llm.complete }));

import { composeSpec } from "../compose";
import { emptyBusinessData } from "../data-types";
import { generateSpec, refineSpec } from "../generate";
import { SiteSpecSchema } from "../spec";

const data = emptyBusinessData({ name: "Acme Clocks", description: "We mend clocks. Family run." });
const heading = (s: ReturnType<typeof composeSpec>) => s.pages[0].sections.find((x) => x.type === "contact")!.heading;
const draft = JSON.stringify({ pages: [{ sections: [{ id: "contact", type: "contact", heading: "Bring us your clock" }] }] });

beforeEach(() => {
  llm.configured.mockReturnValue(true);
  llm.complete.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("generateSpec", () => {
  it("builds a whole site with no key, without calling a model", async () => {
    llm.configured.mockReturnValue(false);
    const r = await generateSpec("u1", data);
    expect(llm.complete).not.toHaveBeenCalled();
    expect(r.ai).toBe(false);
    expect(r.notice).toContain("not set up");
    expect(SiteSpecSchema.safeParse(r.spec).success).toBe(true);
  });

  it("uses the model's wording, metered to the workspace with a bounded reply", async () => {
    llm.complete.mockResolvedValue(draft);
    const r = await generateSpec("u1", data);
    expect(r.ai).toBe(true);
    expect(heading(r.spec)).toBe("Bring us your clock");
    expect(llm.complete).toHaveBeenCalledWith("u1", "generate", expect.any(Array), expect.objectContaining({ maxTokens: 4000 }));
  });

  it("asks once more after an unusable reply, then falls back to the data-built site", async () => {
    llm.complete.mockResolvedValueOnce("sorry, no").mockResolvedValueOnce(draft);
    expect((await generateSpec("u1", data)).ai).toBe(true);
    expect(llm.complete).toHaveBeenCalledTimes(2);

    llm.complete.mockReset();
    llm.complete.mockResolvedValue("<html></html>");
    const r = await generateSpec("u1", data);
    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ ai: false, spec: composeSpec(data) });
  });

  it("still builds the site when the provider fails or the budget is spent", async () => {
    llm.complete.mockRejectedValue(Object.assign(new Error("cap"), { name: "LlmBudgetExceededError" }));
    const r = await generateSpec("u1", data);
    expect(r.ai).toBe(false);
    expect(r.notice).toContain("spending limit");
  });

  it("does not let the model change the style the owner picked", async () => {
    llm.complete.mockResolvedValue(JSON.stringify({ artDirection: "events", pages: [{ sections: [{ id: "contact", type: "contact", heading: "Hi" }] }] }));
    expect((await generateSpec("u1", data, { artDirection: "trades" })).spec.brand.artDirection).toBe("trades");
  });
});

describe("refineSpec", () => {
  it("handles plain requests by rule, with or without a key", async () => {
    const r = await refineSpec("u1", composeSpec(data), "make it darker", data);
    expect(r).toMatchObject({ changed: true });
    expect(llm.complete).not.toHaveBeenCalled();
  });

  it("explains itself when it needs AI and there is none", async () => {
    llm.configured.mockReturnValue(false);
    const spec = composeSpec(data);
    const r = await refineSpec("u1", spec, "make the wording warmer", data);
    expect(r).toMatchObject({ changed: false, spec });
    expect(r.notice).toContain("Without the AI writer");
  });

  it("does not lose sections the model left out of its reply", async () => {
    llm.complete.mockResolvedValue(draft);
    const base = composeSpec(data);
    const r = await refineSpec("u1", base, "make the wording warmer", data);
    expect(r.changed).toBe(true);
    expect(r.spec.pages[0].sections.map((s) => s.id)).toEqual(base.pages[0].sections.map((s) => s.id));
    expect(heading(r.spec)).toBe("Bring us your clock");
  });

  it("changes nothing when the reply cannot be used", async () => {
    llm.complete.mockResolvedValue("{}");
    const base = composeSpec(data);
    expect(await refineSpec("u1", base, "make the wording warmer", data)).toMatchObject({ changed: false, spec: base });
  });
});
