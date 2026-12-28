import { query } from "@/lib/dsql";
import { MAX_OPTIONS, parseOptions, parseOptionValues, sortVariants, type OptionValues, type ProductOption } from "@/lib/inventory/options.shared";
import { minorDigitsFor } from "@/lib/money/minor";

/**
 * The product list as a CSV that can be imported again: one row per thing that is sold, so a product with options
 * gives one row per combination under the main product's name.
 */

export const PRODUCT_EXPORT_COLUMNS = [
  "sku",
  "name",
  "kind",
  ...Array.from({ length: MAX_OPTIONS }, (_, i) => [`option${i + 1}_name`, `option${i + 1}_value`]).flat(),
  "unit_price",
  "cost",
  "currency",
  "tax_rate",
  "stock_on_hand",
  "reorder_point",
  "barcode",
  "pos_category",
  "created_at",
];

interface Row {
  sku: string | null;
  name: string;
  kind: string;
  option_values: string | null;
  parent_id: string | null;
  parent_name: string | null;
  parent_options: string | null;
  unit_price_minor: string | number;
  cost_minor: string | number;
  currency: string;
  tax_rate_bp: number;
  track_stock: boolean;
  stock_on_hand: number;
  reorder_point: number;
  barcode: string | null;
  pos_category: string | null;
  created_at: string | Date;
}

const money = (minor: string | number, currency: string): string => {
  const digits = minorDigitsFor(currency);
  return (Number(minor) / 10 ** digits).toFixed(digits);
};

export async function fetchProductExportRows(dataId: string, range: { from: Date | null; to: Date | null; limit: number }): Promise<Array<Record<string, unknown>>> {
  const values: unknown[] = [dataId];
  const where = ["v.user_id = $1", "v.deleted_at IS NULL", "v.options IS NULL"];
  if (range.from) where.push(`v.created_at >= $${values.push(range.from.toISOString())}`);
  if (range.to) where.push(`v.created_at <= $${values.push(range.to.toISOString())}`);
  const rows = await query<Row>(
    `SELECT v.sku, v.name, v.kind, v.option_values, v.parent_id, p.name AS parent_name, p.options AS parent_options,
            v.unit_price_minor, v.cost_minor, v.currency, v.tax_rate_bp, v.track_stock, v.stock_on_hand, v.reorder_point, v.barcode, v.pos_category, v.created_at
       FROM products v LEFT JOIN products p ON p.id = v.parent_id AND p.user_id = v.user_id
      WHERE ${where.join(" AND ")}
      ORDER BY COALESCE(p.name, v.name) ASC, COALESCE(v.parent_id, v.id) ASC, v.created_at ASC
      LIMIT $${values.push(range.limit)}`,
    values
  );

  // Combinations in the order the choices are listed on the product.
  const groups = new Map<string, Array<Row & { option_values_parsed: OptionValues | null }>>();
  const order: Array<Row | string> = [];
  for (const r of rows) {
    if (!r.parent_id) {
      order.push(r);
      continue;
    }
    if (!groups.has(r.parent_id)) {
      groups.set(r.parent_id, []);
      order.push(r.parent_id);
    }
    groups.get(r.parent_id)!.push({ ...r, option_values_parsed: parseOptionValues(r.option_values) });
  }
  const sorted: Row[] = order.flatMap((entry) => {
    if (typeof entry !== "string") return [entry];
    const list = groups.get(entry)!;
    const options: ProductOption[] = parseOptions(list[0].parent_options) ?? [];
    return sortVariants(
      options,
      list.map((r) => ({ row: r, option_values: r.option_values_parsed }))
    ).map((x) => x.row);
  });

  return sorted.map((r) => {
    const options = r.parent_id ? (parseOptions(r.parent_options) ?? []) : [];
    const chosen = parseOptionValues(r.option_values) ?? {};
    const out: Record<string, unknown> = {
      sku: r.sku,
      name: r.parent_name ?? r.name,
      kind: r.kind,
      unit_price: money(r.unit_price_minor, r.currency),
      cost: money(r.cost_minor, r.currency),
      currency: r.currency,
      tax_rate: String(Number(r.tax_rate_bp) / 100),
      // Left empty for items that do not count stock, so importing the file does not start counting them.
      stock_on_hand: r.track_stock ? Number(r.stock_on_hand) : null,
      reorder_point: Number(r.reorder_point),
      barcode: r.barcode,
      pos_category: r.pos_category,
      created_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
    };
    for (let i = 0; i < MAX_OPTIONS; i++) {
      out[`option${i + 1}_name`] = options[i]?.name ?? null;
      out[`option${i + 1}_value`] = options[i] ? (chosen[options[i].name] ?? null) : null;
    }
    return Object.fromEntries(PRODUCT_EXPORT_COLUMNS.map((c) => [c, out[c] ?? null]));
  });
}
