/**
 * Product options (size, colour …) — pure and safe to use in the browser.
 *
 * A product with options is a group: it is not sold itself. Each combination is an ordinary product row of its own
 * (`parent_id` points at the group), with its own price, barcode and stock, so everything that already works with
 * products (the till, invoices, orders, stock counts, the books) works with a combination unchanged.
 */

export const MAX_OPTIONS = 3;
export const MAX_OPTION_VALUES = 50;
export const MAX_VARIANTS = 100;
export const MAX_OPTION_NAME = 30;
export const MAX_OPTION_VALUE = 40;

export interface ProductOption {
  name: string;
  values: string[];
}

/** Option name → the value this combination has, for example { Size: "S", Colour: "Red" }. */
export type OptionValues = Record<string, string>;

const tidy = (s: string): string => s.trim().replace(/\s+/g, " ");

/** "S, M, M ,L" → ["S", "M", "L"]: trimmed, blanks and repeats (any case) removed, order kept. */
export function splitValues(raw: string): string[] {
  return uniqueValues(raw.split(","));
}

export function uniqueValues(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const t = tidy(v);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

/** Every combination, the first option changing slowest (S/Red, S/Blue, M/Red …). */
export function combinations(options: readonly ProductOption[]): OptionValues[] {
  if (options.length === 0) return [];
  let out: OptionValues[] = [{}];
  for (const o of options) {
    const next: OptionValues[] = [];
    for (const base of out) for (const v of o.values) next.push({ ...base, [o.name]: v });
    out = next;
  }
  return out;
}

/** Identifies one combination whatever the letter case. */
export function comboKey(options: readonly { name: string }[], values: OptionValues): string {
  return options.map((o) => (values[o.name] ?? "").trim().toLowerCase()).join("\u001f");
}

export interface CombinationMatch<T> {
  key: string;
  values: OptionValues;
  /** The saved combination this one continues (keeps its stock, codes and history). */
  existing: T | null;
  /** Ticked to start with: false for a combination the person had left out before. */
  offered: boolean;
}

/**
 * For the product editor: line the combinations of the options as typed up with the ones already saved, so that
 * adding, renaming or removing a choice (or a whole option) carries stock and codes over instead of losing them.
 */
export function matchCombinations<T extends { option_values?: OptionValues | null }>(
  options: readonly ProductOption[],
  savedOptions: readonly ProductOption[] | null,
  saved: readonly T[]
): Array<CombinationMatch<T>> {
  const lower = (values: OptionValues | null | undefined): Map<string, string> => new Map(Object.entries(values ?? {}).map(([k, v]) => [k.toLowerCase(), v.toLowerCase()]));
  const rows = combinations(options).map((values) => ({ key: comboKey(options, values), values, existing: null as T | null }));
  const free = new Set<T>(saved);
  const take = (row: (typeof rows)[number], v: T) => {
    row.existing = v;
    free.delete(v);
  };
  const contains = (big: Map<string, string>, small: Map<string, string>) => [...small].every(([k, v]) => big.get(k) === v);
  // 1. The same choices.
  for (const row of rows) {
    const want = lower(row.values);
    const hit = [...free].find((v) => lower(v.option_values).size === want.size && contains(want, lower(v.option_values)));
    if (hit) take(row, hit);
  }
  // 2. A choice or an option was renamed: same shape, so the same place in the lists is the same thing.
  if (savedOptions && savedOptions.length === options.length && options.every((o, i) => o.values.length === savedOptions[i].values.length)) {
    const place = (list: readonly ProductOption[], values: OptionValues) => list.map((o) => o.values.findIndex((x) => x.toLowerCase() === (values[o.name] ?? "").toLowerCase())).join(",");
    for (const row of rows.filter((r) => !r.existing)) {
      const hit = [...free].find((v) => place(savedOptions, v.option_values ?? {}) === place(options, row.values));
      if (hit) take(row, hit);
    }
  }
  // 3. An option was added or removed: carry each saved one to the first combination that agrees with it.
  for (const v of [...free]) {
    const had = lower(v.option_values);
    if (had.size === options.length) continue;
    const row = rows.find((r) => {
      if (r.existing) return false;
      const want = lower(r.values);
      return had.size < want.size ? contains(want, had) : contains(had, want);
    });
    if (row) take(row, v);
  }
  const known = (values: OptionValues): boolean =>
    savedOptions !== null &&
    savedOptions.length === options.length &&
    savedOptions.every((o) => o.values.some((x) => x.toLowerCase() === (lower(values).get(o.name.toLowerCase()) ?? "")));
  return rows.map((r) => ({ ...r, offered: r.existing !== null || !known(r.values) }));
}

/** Combinations in the order the choices are listed (S before M before L), not alphabetically. */
export function sortVariants<T extends { option_values: OptionValues | null }>(options: readonly ProductOption[], variants: readonly T[]): T[] {
  const rank = (v: T): number[] => options.map((o) => o.values.findIndex((x) => x.toLowerCase() === (v.option_values?.[o.name] ?? "").toLowerCase()));
  return [...variants].sort((a, b) => {
    const x = rank(a);
    const y = rank(b);
    const i = x.findIndex((n, k) => n !== y[k]);
    return i < 0 ? 0 : x[i] - y[i];
  });
}

/** "S / Red" */
export function variantLabel(options: readonly { name: string }[], values: OptionValues): string {
  return options.map((o) => values[o.name]).filter(Boolean).join(" / ");
}

/** "T-shirt (S / Red)", at most 200 characters (the product name is shortened, never the choice). */
export function variantName(parentName: string, options: readonly { name: string }[], values: OptionValues): string {
  const suffix = ` (${variantLabel(options, values)})`;
  return `${parentName.slice(0, Math.max(1, 200 - suffix.length)).trimEnd()}${suffix}`;
}

export function parseOptions(raw: string | null | undefined): ProductOption[] | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return null;
    const out = v.filter((o): o is ProductOption => Boolean(o) && typeof o === "object" && typeof (o as ProductOption).name === "string" && Array.isArray((o as ProductOption).values));
    return out.length > 0 ? out.map((o) => ({ name: o.name, values: o.values.map(String) })) : null;
  } catch {
    return null;
  }
}

export function parseOptionValues(raw: string | null | undefined): OptionValues | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, String(x)]));
  } catch {
    return null;
  }
}

/** What is wrong with a set of options, in words for the person typing them; null when nothing is. */
export function optionsProblem(options: readonly ProductOption[]): string | null {
  if (options.length > MAX_OPTIONS) return `A product can have at most ${MAX_OPTIONS} options.`;
  const names = new Set<string>();
  let total = 1;
  for (const o of options) {
    const name = tidy(o.name);
    if (!name) return "Give every option a name, for example Size.";
    if (name.length > MAX_OPTION_NAME) return `An option name can be at most ${MAX_OPTION_NAME} characters.`;
    if (names.has(name.toLowerCase())) return `"${name}" is listed twice.`;
    names.add(name.toLowerCase());
    const values = uniqueValues(o.values);
    if (values.length === 0) return `Add at least one choice for ${name}.`;
    if (values.length > MAX_OPTION_VALUES) return `${name} can have at most ${MAX_OPTION_VALUES} choices.`;
    if (values.some((v) => v.length > MAX_OPTION_VALUE)) return `A choice can be at most ${MAX_OPTION_VALUE} characters.`;
    total *= values.length;
  }
  if (options.length > 0 && total > MAX_VARIANTS * 5) return `That makes too many combinations. A product can have at most ${MAX_VARIANTS}.`;
  return null;
}

/** Tidied copy (spaces and repeats removed). Call after `optionsProblem` returned null. */
export function cleanOptions(options: readonly ProductOption[]): ProductOption[] {
  return options.map((o) => ({ name: tidy(o.name), values: uniqueValues(o.values) }));
}
