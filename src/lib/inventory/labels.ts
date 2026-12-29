import { createHash, randomInt } from "crypto";
import { barcodeProblem, encodeBarcode, type Bars } from "@/lib/barcode/encode";
import { query, queryOne } from "@/lib/dsql";
import { fmtMinorMoney, minorWithCode } from "@/lib/money/minor";
import type { BuiltPdf } from "@/lib/pdf/documents";
import { encodePdfString, measureText, PdfDocument, type PdfFont, type PdfPage } from "@/lib/pdf/writer";
import { LABEL_MAX, labelCode, type LabelLayout } from "./labels.shared";

/**
 * Price and barcode labels, as a PDF whose pages are the real size of the sheet or the roll label.
 */

export class LabelError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "LabelError";
  }
}

const MM = 72 / 25.4;
interface Sheet { page: [number, number]; label: [number, number]; cols: number; rows: number; left: number; top: number; pitch: [number, number] }
/** All in points. The sheets are the common 65-up A4 and 30-up US Letter ones. */
export const SHEETS: Record<LabelLayout, Sheet> = {
  "a4-65": { page: [210 * MM, 297 * MM], label: [38.1 * MM, 21.2 * MM], cols: 5, rows: 13, left: 4.75 * MM, top: 10.7 * MM, pitch: [40.6 * MM, 21.2 * MM] },
  "letter-30": { page: [612, 792], label: [189, 72], cols: 3, rows: 10, left: 13.5, top: 36, pitch: [198, 72] },
  "roll-50x25": { page: [50 * MM, 25 * MM], label: [50 * MM, 25 * MM], cols: 1, rows: 1, left: 0, top: 0, pitch: [50 * MM, 25 * MM] },
};
/** Thinner bars than this do not scan reliably from an ordinary printer. */
const MIN_MODULE = 0.19 * MM;
const MAX_MODULE = 0.4 * MM;

export interface LabelItem {
  name: string;
  code: string;
  sku: string | null;
  price_minor: number;
  currency: string;
  qty: number;
}
export interface LabelShow { name: boolean; price: boolean; sku: boolean }

const printable = (s: string): boolean => !encodePdfString(s.replace(/\?/g, "")).includes("?");
/** The printed price. The PDF fonts have no sign for some currencies, which then show their code. */
export function labelPrice(minor: number, currency: string): string {
  const pretty = fmtMinorMoney(minor, currency).replace(/[\u202f\u00a0]/g, " ");
  return printable(pretty) ? pretty : minorWithCode(minor, currency);
}

function fit(text: string, width: number, size: number, font: PdfFont): string {
  if (measureText(text, size, font) <= width) return text;
  let s = text;
  while (s && measureText(`${s}…`, size, font) > width) s = s.slice(0, -1);
  return `${s.trimEnd()}…`;
}

const moduleSize = (bars: Bars, width: number): number => Math.min(MAX_MODULE, width / (bars.modules + bars.quiet * 2));

/** Null when the code fits on this label at a size a scanner can read. */
export function fitProblem(code: string, layout: LabelLayout): string | null {
  const problem = barcodeProblem(code);
  if (problem) return problem;
  return moduleSize(encodeBarcode(code), SHEETS[layout].label[0]) < MIN_MODULE ? "has a code too long to scan at this label size. Choose a larger label or give it a shorter code" : null;
}

function drawLabel(page: PdfPage, x: number, y: number, sheet: Sheet, it: LabelItem, bars: Bars, show: LabelShow): void {
  const [w, h] = sheet.label;
  const pad = 4;
  const inner = w - pad * 2;
  const mid = x + w / 2;
  let top = y + 4;
  if (show.name) {
    page.text(mid, top + 6.5, fit(it.name, inner, 7, "Helvetica-Bold"), { size: 7, font: "Helvetica-Bold", align: "center" });
    top += 9.5;
  }
  let bottom = y + h - 4;
  const sku = show.sku && it.sku && it.sku !== it.code ? it.sku : null;
  if (show.price || sku) {
    const price = show.price ? labelPrice(it.price_minor, it.currency) : "";
    const priceWidth = price ? measureText(price, 9, "Helvetica-Bold") : 0;
    if (sku && price) {
      page.text(x + pad, bottom, fit(sku, Math.max(0, inner - priceWidth - 4), 6, "Helvetica"), { size: 6 });
      page.text(x + w - pad, bottom, price, { size: 9, font: "Helvetica-Bold", align: "right" });
    } else page.text(mid, bottom, price || fit(sku!, inner, 6, "Helvetica"), price ? { size: 9, font: "Helvetica-Bold", align: "center" } : { size: 6, align: "center" });
    bottom -= price ? 9.5 : 7;
  }
  page.text(mid, bottom, fit(it.code, inner, 6, "Helvetica"), { size: 6, align: "center" });
  bottom -= 6.5;
  const unit = moduleSize(bars, w);
  let bx = mid - (bars.modules * unit) / 2;
  bars.widths.forEach((m, i) => {
    if (i % 2 === 0) page.rect(bx, top, m * unit, bottom - top, { fill: [0, 0, 0] });
    bx += m * unit;
  });
}

export function buildLabelsPdf(items: readonly LabelItem[], layout: LabelLayout, show: LabelShow): BuiltPdf {
  const count = items.reduce((n, i) => n + i.qty, 0);
  if (count < 1) throw new LabelError("Choose at least one label to print.");
  if (count > LABEL_MAX) throw new LabelError(`You can print at most ${LABEL_MAX} labels at a time. This is ${count}.`);
  const sheet = SHEETS[layout];
  const doc = new PdfDocument({ width: sheet.page[0], height: sheet.page[1], title: "Product labels", producer: "KernelHub PDF" });
  const perPage = sheet.cols * sheet.rows;
  let n = 0;
  let page: PdfPage | null = null;
  for (const it of items) {
    if (it.qty < 1) continue;
    const problem = fitProblem(it.code, layout);
    if (problem) throw new LabelError(`“${it.name}” ${problem}.`);
    if (show.name && !printable(it.name)) throw new LabelError(`The name “${it.name}” has letters or symbols that labels cannot print yet. Untick Name to print the labels without names.`);
    const bars = encodeBarcode(it.code);
    for (let c = 0; c < it.qty; c++, n++) {
      const slot = n % perPage;
      if (slot === 0 || !page) page = doc.addPage();
      drawLabel(page, sheet.left + (slot % sheet.cols) * sheet.pitch[0], sheet.top + Math.floor(slot / sheet.cols) * sheet.pitch[1], sheet, it, bars, show);
    }
  }
  const bytes = doc.render();
  return { bytes, filename: "product-labels.pdf", hash: createHash("sha256").update(bytes).digest("hex"), signed: false };
}

interface ProductRow {
  id: string; name: string; sku: string | null; barcode: string | null; unit_price_minor: string | number; currency: string; options: string | null; kind: string; active: boolean;
}

/** Labels for chosen products and options, in the order asked for. */
export async function labelsFor(dataId: string, wanted: ReadonlyArray<{ id: string; qty: number }>, layout: LabelLayout, show: LabelShow): Promise<BuiltPdf> {
  const total = wanted.reduce((n, w) => n + w.qty, 0);
  if (total > LABEL_MAX) throw new LabelError(`You can print at most ${LABEL_MAX} labels at a time. This is ${total}.`);
  const rows = await query<ProductRow>(
    `SELECT id, name, sku, barcode, unit_price_minor, currency, options, kind, active FROM products WHERE user_id = $1 AND id = ANY($2::text[]) AND deleted_at IS NULL`,
    [dataId, [...new Set(wanted.map((w) => w.id))]]
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const items = wanted.map(({ id, qty }) => {
    const p = byId.get(id);
    if (!p) throw new LabelError("One of these products no longer exists. Close this and try again.", 404);
    if (p.options) throw new LabelError(`“${p.name}” comes in options. Print labels for each option instead, because that is what the till sells.`);
    return { row: p, name: p.name, code: labelCode(p), sku: p.sku, price_minor: Number(p.unit_price_minor), currency: p.currency, qty };
  });
  // The till looks for a barcode first. A SKU that is someone else's barcode would ring up the wrong thing.
  const bySku = items.filter((i) => !i.row.barcode?.trim() && i.code);
  if (bySku.length > 0) {
    const clash = await query<{ id: string; name: string; barcode: string }>(
      `SELECT id, name, barcode FROM products WHERE user_id = $1 AND barcode = ANY($2::text[]) AND deleted_at IS NULL AND active = TRUE AND options IS NULL`,
      [dataId, bySku.map((i) => i.code)]
    );
    for (const i of bySku) {
      const other = clash.find((c) => c.barcode === i.code && c.id !== i.row.id);
      if (other) throw new LabelError(`The SKU of “${i.name}” is also the barcode of “${other.name}”, so the till would ring up the wrong item. Change one of them first.`, 409);
    }
  }
  return buildLabelsPdf(items, layout, show);
}

/** Letters and digits that are hard to mix up when read aloud or typed in. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
export const newCode = (): string => `K${Array.from({ length: 7 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")}`;

/**
 * Give a product without a barcode or SKU a short code of its own. One statement checks that nothing else uses the code
 * and that the product still has none, so an existing code is never replaced.
 */
export async function createProductCode(dataId: string, id: string, make: () => string = newCode): Promise<string> {
  for (let i = 0; i < 6; i++) {
    const code = make();
    const rows = await query<{ barcode: string }>(
      `UPDATE products SET barcode = $3, updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL AND options IS NULL AND COALESCE(barcode, '') = '' AND COALESCE(sku, '') = ''
          AND NOT EXISTS (SELECT 1 FROM products x WHERE x.user_id = $2 AND x.deleted_at IS NULL AND x.id <> $1 AND (x.barcode = $3 OR x.sku = $3))
        RETURNING barcode`,
      [id, dataId, code]
    );
    if (rows.length > 0) return rows[0].barcode;
    const p = await queryOne<{ barcode: string | null; sku: string | null; options: string | null }>(`SELECT barcode, sku, options FROM products WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [id, dataId]);
    if (!p) throw new LabelError("Product not found", 404);
    if (p.options) throw new LabelError("This product comes in options. Give each option its own code.", 409);
    if (labelCode(p)) throw new LabelError("This product already has a code.", 409);
  }
  throw new LabelError("Could not find a free code. Try again.", 409);
}
