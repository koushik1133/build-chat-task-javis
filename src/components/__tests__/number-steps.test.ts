import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** The start tag of every <Input>/<input>, read to its own closing ">" (arrow functions contain one too). */
function inputTags(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/<(?:Input|input)\b/g)) {
    let depth = 0;
    let i = m.index;
    for (; i < src.length; i++) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
      else if (src[i] === ">" && depth === 0) break;
    }
    out.push(src.slice(m.index, i + 1));
  }
  return out;
}

const root = join(process.cwd(), "src");
const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".tsx"));
const numbers = files.flatMap((f) => inputTags(readFileSync(join(root, f), "utf8")).filter((t) => t.includes('type="number"')).map((tag) => ({ f, tag })));

describe("number inputs", () => {
  it("never use a step above 1: browsers refuse every value between the steps", () => {
    expect(numbers.length).toBeGreaterThan(100);
    const coarse = numbers.filter(({ tag }) => Number(/\bstep=(?:\{|")([\d.]+)/.exec(tag)?.[1] ?? 1) > 1);
    expect(coarse.map(({ f }) => f)).toEqual([]);
  });

  it("asks for decimals only where the browser accepts them", () => {
    const refused = numbers.filter(({ tag }) => tag.includes('inputMode="decimal"') && !/\bstep=/.test(tag));
    expect(refused.map(({ f }) => f)).toEqual([]);
  });

  it("gives phones a decimal key wherever decimals are accepted", () => {
    const noKey = numbers.filter(({ tag }) => tag.includes('inputMode="numeric"') && /\bstep=(?:\{|")(?:0?\.\d|any)/.test(tag));
    expect(noKey.map(({ f }) => f)).toEqual([]);
  });

  it("the agency project budget stays in whole units: its column is an INTEGER and refuses cents", () => {
    const tag = numbers.find(({ f, tag: x }) => f.includes("(app)/agency/page.tsx") && x.includes("projectForm.budget"))?.tag;
    expect(tag).toContain("step={1}");
  });

  it("a contact's deal value takes cents", () => {
    const tag = numbers.find(({ f, tag: x }) => f.includes("(app)/crm/page.tsx") && x.includes("form.deal_value"))?.tag;
    expect(tag).toContain('step="0.01"');
  });
});
