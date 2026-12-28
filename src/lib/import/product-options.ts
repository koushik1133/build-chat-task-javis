import { query } from "@/lib/dsql";
import { cleanOptions, MAX_OPTIONS, parseOptions, parseOptionValues, variantLabel, type ProductOption } from "@/lib/inventory/options.shared";
import { createProductWithOptions } from "@/lib/inventory/save";
import { OptionsError, saveProductOptions, type VariantInput } from "@/lib/inventory/variants";
import type { ImportField, NormalisedRow } from "./targets";

/**
 * Products with options in a CSV file: one row per combination, all carrying the same product name, with the option
 * names and choices in their own columns.
 */

const s = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim().replace(/\s+/g, " ") : null);
const low = (v: unknown): string => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const POSITIONS = Array.from({ length: MAX_OPTIONS }, (_, i) => i + 1);

export const OPTION_FIELDS: ImportField[] = POSITIONS.flatMap((i): ImportField[] => [
  {
    key: `option${i}_name`,
    label: `Option ${i} name`,
    type: "string",
    exactHeaderOnly: true,
    synonyms: [`option ${i} name`, `option${i} name`],
    ...(i === 1 ? { description: "For products that come in options, for example Size. Give one row for each choice, all with the same product name." } : {}),
  },
  { key: `option${i}_value`, label: `Option ${i} choice`, type: "string", exactHeaderOnly: true, synonyms: [`option ${i} value`, `option${i} value`, `option ${i} choice`, `option ${i}`] },
]);

export interface RowChoice {
  name: string | null;
  value: string;
}

export function rowChoices(r: NormalisedRow): RowChoice[] {
  return POSITIONS.flatMap((i) => {
    const value = s(r[`option${i}_value`]);
    // Some shop systems write "Default Title" for a product that has no options at all.
    return value && value.toLowerCase() !== "default title" ? [{ name: s(r[`option${i}_name`]), value }] : [];
  });
}

export const isChoiceRow = (r: NormalisedRow): boolean => rowChoices(r).length > 0;

/** The same product name and the same choices is the same item, whatever it costs. */
export function choiceKey(name: unknown, values: readonly unknown[]): string | null {
  return low(name) && values.length > 0 ? `choice:${low(name)}|${values.map(low).sort().join("|")}` : null;
}

interface Item {
  choices: RowChoice[];
  sku: string | null;
  barcode: string | null;
  price: number;
  cost: number;
  stock: number | null;
  reorder: number;
  kind: string;
  currency: string;
  taxBp: number;
  category: string | null;
}

export interface ChoiceRow extends Item {
  name: string;
}

interface Existing {
  id: string;
  options: string | null;
  name: string;
}

/** Add one product's rows: to the product of that name if it has options already, otherwise to a new one. */
async function importGroup(dataId: string, name: string, rows: ChoiceRow[]): Promise<void> {
  const found = await query<Existing>(
    `SELECT id, name, options FROM products WHERE user_id = $1 AND lower(name) = $2 AND parent_id IS NULL AND deleted_at IS NULL ORDER BY created_at ASC, id ASC`,
    [dataId, low(name)]
  );
  const group = found.find((p) => parseOptions(p.options));
  if (!group && found.length > 0) throw new OptionsError(`"${name}" is already a product without options. Add options to it in the product editor, or use another name.`);

  const current = group ? parseOptions(group.options)! : null;
  const width = current ? current.length : Math.max(...rows.map((r) => r.choices.length));
  const names: string[] = current
    ? current.map((o) => o.name)
    : Array.from({ length: width }, (_, i) => rows.map((r) => r.choices[i]?.name).find(Boolean) ?? `Option ${i + 1}`);
  const options: ProductOption[] = names.map((label, i) => ({ name: label, values: current ? [...current[i].values] : [] }));

  /** This row's choices in the product's option order, adding any new choice to the lists. */
  const valuesOf = (row: ChoiceRow): Record<string, string> => {
    const out: Record<string, string> = {};
    row.choices.forEach((c, position) => {
      const at = c.name ? names.findIndex((x) => low(x) === low(c.name)) : position;
      if (at < 0 || at >= names.length) throw new OptionsError(`"${name}" has the options ${names.join(", ")}. Change its options in the product editor first.`);
      let value = options[at].values.find((v) => low(v) === low(c.value));
      if (value === undefined) options[at].values.push((value = c.value));
      out[names[at]] = value;
    });
    const missing = names.find((x) => out[x] === undefined);
    if (missing) throw new OptionsError(`Give a ${missing} on every row of "${name}".`);
    return out;
  };

  const saved = group
    ? await query<{ id: string; option_values: string | null; sku: string | null }>(`SELECT id, option_values, sku FROM products WHERE user_id = $1 AND parent_id = $2 AND deleted_at IS NULL`, [dataId, group.id])
    : [];
  const keyOf = (values: Record<string, string>): string => names.map((x) => low(values[x])).join("|");
  const byKey = new Map(saved.map((v) => [keyOf(parseOptionValues(v.option_values) ?? {}), v]));
  const variants: VariantInput[] = saved.map((v) => ({ id: v.id, values: parseOptionValues(v.option_values) ?? {} }));
  const added = new Set<string>();
  for (const row of rows) {
    const values = valuesOf(row);
    const key = keyOf(values);
    const have = byKey.get(key);
    if (have) {
      // A batch that failed part way is retried row by row: what an earlier try saved is done, not a clash.
      if (low(have.sku) === low(row.sku)) continue;
      throw new OptionsError(`"${name}" already has ${variantLabel(options, values)}.`);
    }
    if (added.has(key)) throw new OptionsError(`"${name}" has ${variantLabel(options, values)} on two rows.`);
    added.add(key);
    variants.push({
      values,
      sku: row.sku,
      barcode: row.barcode,
      unit_price_minor: row.price,
      cost_minor: row.cost,
      reorder_point: row.reorder,
      ...(row.stock === null ? {} : { stock_on_hand: row.stock }),
    });
  }
  if (added.size === 0) return;

  const track = rows.some((r) => r.stock !== null && r.kind === "product");
  if (group) {
    await saveProductOptions(dataId, group.id, { options: cleanOptions(options), variants, track_stock: track ? true : undefined });
    return;
  }
  const first = rows[0];
  await createProductWithOptions(dataId, {
    name,
    sku: null,
    description: null,
    kind: first.kind as "product" | "service" | "rental",
    unit: "each",
    unit_price_minor: first.price,
    cost_minor: first.cost,
    currency: first.currency,
    tax_rate_bp: first.taxBp,
    track_stock: track,
    stock_on_hand: 0,
    reorder_point: 0,
    active: true,
    barcode: null,
    pos_category: first.category,
    options: cleanOptions(options),
    variants,
  });
}

/** Every row here has choices. Rows of one product name become one product with options. */
export async function importChoiceRows(dataId: string, rows: ChoiceRow[]): Promise<void> {
  const groups = new Map<string, ChoiceRow[]>();
  for (const row of rows) groups.set(low(row.name), [...(groups.get(low(row.name)) ?? []), row]);
  for (const list of groups.values()) await importGroup(dataId, list[0].name.trim(), list);
}

/** The stock quantity as a whole number, or null when the row gives none. */
export const wholeStock = (r: NormalisedRow): number | null => {
  const given = n(r.stock_on_hand);
  return given === null ? null : Math.max(0, Math.round(given));
};
