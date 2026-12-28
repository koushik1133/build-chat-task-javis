import { describe, expect, it } from "vitest";
import {
  combinations,
  comboKey,
  matchCombinations,
  optionsProblem,
  parseOptions,
  splitValues,
  variantLabel,
  variantName,
  type OptionValues,
  type ProductOption,
} from "../options.shared";
import { heuristicMapping } from "@/lib/import/mapping";
import { dedupeKeyFor } from "@/lib/import/run";
import { rowChoices } from "@/lib/import/product-options";
import { IMPORT_TARGETS } from "@/lib/import/targets";
import { eligibleSubtotal } from "@/lib/engagement/pure";

const size: ProductOption = { name: "Size", values: ["S", "M"] };
const colour: ProductOption = { name: "Colour", values: ["Red", "Blue"] };
const saved = (id: string, values: OptionValues) => ({ id, option_values: values });

describe("product options", () => {
  it("builds every combination in the order the choices are listed", () => {
    const all = combinations([size, colour]);
    expect(all.map((v) => variantLabel([size, colour], v))).toEqual(["S / Red", "S / Blue", "M / Red", "M / Blue"]);
    expect(new Set(all.map((v) => comboKey([size, colour], v))).size).toBe(4);
    expect(variantName("Tee", [size, colour], all[0])).toBe("Tee (S / Red)");
  });

  it("splits typed choices and drops repeats", () => {
    expect(splitValues(" S, M ,m,, L ")).toEqual(["S", "M", "L"]);
  });

  it("explains what is wrong with a set of options", () => {
    expect(optionsProblem([size, colour])).toBeNull();
    expect(optionsProblem([{ name: "", values: ["S"] }])).toBeTruthy();
    expect(optionsProblem([{ name: "Size", values: [] }])).toBeTruthy();
    expect(optionsProblem([size, { name: "size", values: ["L"] }])).toBeTruthy();
    const many = Array.from({ length: 30 }, (_, i) => String(i));
    expect(optionsProblem([{ name: "A", values: many }, { name: "B", values: many }])).toContain("100");
  });

  it("reads stored options and ignores a plain product", () => {
    expect(parseOptions(JSON.stringify([size]))).toEqual([size]);
    expect(parseOptions(null)).toBeNull();
    expect(parseOptions("not json")).toBeNull();
  });

  it("keeps saved combinations when a choice is renamed", () => {
    const out = matchCombinations([{ name: "Size", values: ["Small", "M"] }], [size], [saved("a", { Size: "S" }), saved("b", { Size: "M" })]);
    expect(out.map((r) => r.existing?.id)).toEqual(["a", "b"]);
  });

  it("keeps saved combinations when a choice is added, and offers only the new one", () => {
    const out = matchCombinations([{ name: "Size", values: ["S", "M", "L"] }], [size], [saved("a", { Size: "S" })]);
    expect(out.map((r) => [r.values.Size, r.existing?.id ?? null, r.offered])).toEqual([
      ["S", "a", true],
      // Left out before: stays unticked.
      ["M", null, false],
      ["L", null, true],
    ]);
  });

  it("carries each saved combination over when an option is added or removed", () => {
    const added = matchCombinations([size, colour], [size], [saved("a", { Size: "S" }), saved("b", { Size: "M" })]);
    expect(added.filter((r) => r.existing).map((r) => [r.existing!.id, r.values.Size, r.values.Colour])).toEqual([["a", "S", "Red"], ["b", "M", "Red"]]);
    const removed = matchCombinations([size], [size, colour], [saved("a", { Size: "S", Colour: "Blue" })]);
    expect(removed.filter((r) => r.existing).map((r) => r.existing!.id)).toEqual(["a"]);
  });
});

describe("product options in a CSV file", () => {
  const target = IMPORT_TARGETS.products;

  it("matches the option columns and no look-alike heading", () => {
    const { mapping } = heuristicMapping(["name", "option1_name", "option1_value", "price"], [["Tee", "Size", "S", "9.00"]], target);
    expect(mapping).toMatchObject({ name: "name", option1_name: "option1_name", option1_value: "option1_value", unit_price_minor: "price" });
    const plain = heuristicMapping(["Item name", "Value", "Option"], [["Tee", "9.00", "x"]], target).mapping;
    expect(plain.option1_name ?? null).toBeNull();
    expect(plain.option1_value ?? null).toBeNull();
  });

  it("tells the choices of one product apart", () => {
    const row = (value: string) => ({ name: "Tee", unit_price_minor: 900, option1_name: "Size", option1_value: value });
    expect(dedupeKeyFor(row("S"), target)).not.toBe(dedupeKeyFor(row("M"), target));
    // The same choice is the same item whatever it costs.
    expect(dedupeKeyFor({ ...row("S"), unit_price_minor: 1200 }, target)).toBe(dedupeKeyFor(row("s"), target));
    expect(rowChoices({ option1_name: "Title", option1_value: "Default Title" })).toEqual([]);
  });
});

describe("a discount code limited to certain products", () => {
  it("covers every choice of a listed product", () => {
    const voucher = { applies_to: "products" as const, applies_config: { product_ids: ["tee"] } };
    expect(eligibleSubtotal(voucher, [{ product_id: "tee-s", parent_id: "tee", line_minor: 900 }, { product_id: "mug", line_minor: 500 }])).toBe(900);
  });
});
