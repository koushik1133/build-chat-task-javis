/**
 * Pure (client-safe) asset maths: monthly depreciation schedules
 * (straight-line and declining balance), disposal gain/loss, maintenance
 * recurrence, and a Code 128-B barcode encoder for asset labels.
 */

export const ASSET_STATUSES = ["in_service", "maintenance", "disposed"] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];
export const DEPRECIATION_METHODS = ["straight_line", "declining"] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];
export const MAINTENANCE_KINDS = ["preventive", "repair", "inspection"] as const;
export type MaintenanceKind = (typeof MAINTENANCE_KINDS)[number];

/** "YYYY-MM" for a date (UTC). */
export function periodKeyOf(d: Date | string): string {
  const x = typeof d === "string" ? new Date(d.length === 10 ? `${d}T00:00:00Z` : d) : d;
  return `${x.getUTCFullYear()}-${String(x.getUTCMonth() + 1).padStart(2, "0")}`;
}
export function isPeriodKey(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}
export function addMonths(periodKey: string, n: number): string {
  const [y, m] = periodKey.split("-").map(Number);
  const idx = y * 12 + (m - 1) + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}
export function monthsBetween(a: string, b: string): number {
  const [ya, ma] = a.split("-").map(Number);
  const [yb, mb] = b.split("-").map(Number);
  return yb * 12 + mb - (ya * 12 + ma);
}
/** The calendar month before `d` (default now): the period a month-end run posts. */
export function previousPeriodKey(d: Date = new Date()): string {
  return addMonths(periodKeyOf(d), -1);
}
function daysInMonth(periodKey: string): number {
  const [y, m] = periodKey.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export interface DepreciableAsset {
  cost_minor: number;
  salvage_minor: number;
  useful_life_months: number;
  method: DepreciationMethod;
  /** YYYY-MM-DD (in-service date). */
  purchase_date: string;
  /** When disposed: depreciation stops at this date (that month is prorated). */
  disposed_at?: string | null;
  /** Declining-balance factor (2 = double declining). */
  declining_factor?: number;
}
export interface DepreciationRow {
  period_key: string;
  amount_minor: number;
  accumulated_minor: number;
  book_value_minor: number;
}

/**
 * Monthly schedule. Mid-month start: the first month is prorated by the days
 * in service (purchase day inclusive), and the remaining fraction is taken in
 * the month after the life ends, so the total always equals cost − salvage.
 *
 * Straight line: the accumulated amount after t months of service is
 * round(depreciable × t / life); each row is the difference (no rounding drift).
 *
 * Declining balance: book × factor ÷ life each month (prorated in the first
 * month), switching to straight line over the remaining life when that is
 * larger, never below salvage, fully written down to salvage at the end.
 *
 * Disposal: rows stop in the disposal month, prorated to the disposal day.
 */
export function depreciationSchedule(a: DepreciableAsset): DepreciationRow[] {
  const cost = Math.max(Math.round(a.cost_minor), 0);
  const salvage = Math.min(Math.max(Math.round(a.salvage_minor), 0), cost);
  const depreciable = cost - salvage;
  const life = Math.max(Math.trunc(a.useful_life_months), 1);
  if (depreciable <= 0 || !a.purchase_date) return [];
  const start = periodKeyOf(a.purchase_date);
  const day = Number(a.purchase_date.slice(8, 10)) || 1;
  const firstFrac = (daysInMonth(start) - day + 1) / daysInMonth(start);
  const disposalKey = a.disposed_at ? periodKeyOf(a.disposed_at) : null;
  const disposalFrac = a.disposed_at ? Math.min(Number(new Date(a.disposed_at).getUTCDate()) / daysInMonth(disposalKey as string), 1) : 1;
  const periods = firstFrac < 1 ? life + 1 : life;
  const rows: DepreciationRow[] = [];
  let acc = 0;
  let book = cost;
  const factor = a.declining_factor && a.declining_factor > 0 ? a.declining_factor : 2;
  let elapsed = 0; // months of service (fractional) through the end of the previous row
  for (let i = 0; i < periods; i++) {
    const key = addMonths(start, i);
    if (disposalKey && monthsBetween(disposalKey, key) > 0) break;
    let frac = i === 0 ? firstFrac : 1;
    if (i === periods - 1 && firstFrac < 1) frac = 1 - firstFrac;
    const isDisposal = disposalKey === key;
    if (isDisposal) frac = i === 0 ? Math.max(disposalFrac - (1 - firstFrac), 0) : Math.min(frac, disposalFrac);
    let amount: number;
    if (a.method === "straight_line") {
      const target = Math.min(Math.round((depreciable * Math.min(elapsed + frac, life)) / life), depreciable);
      amount = target - acc;
    } else {
      const remainingLife = Math.max(life - elapsed, frac);
      const ddb = (book * factor * frac) / life;
      const sl = ((book - salvage) * frac) / remainingLife;
      amount = Math.round(Math.max(ddb, sl));
      const last = !isDisposal && i === periods - 1;
      if (last || book - amount < salvage) amount = book - salvage;
    }
    amount = Math.max(Math.min(amount, book - salvage), 0);
    acc += amount;
    book -= amount;
    elapsed += frac;
    rows.push({ period_key: key, amount_minor: amount, accumulated_minor: acc, book_value_minor: book });
    if (isDisposal || book <= salvage) break;
  }
  return rows;
}

/** Accumulated depreciation and book value at the end of a period (0 before the schedule starts). */
export function bookValueAt(a: DepreciableAsset, periodKey: string): { accumulated_minor: number; book_value_minor: number } {
  let acc = 0;
  for (const r of depreciationSchedule(a)) {
    if (monthsBetween(r.period_key, periodKey) < 0) break;
    acc = r.accumulated_minor;
  }
  return { accumulated_minor: acc, book_value_minor: Math.max(Math.round(a.cost_minor), 0) - acc };
}

/** Gain (positive) or loss (negative) on disposal: proceeds − book value at the disposal date. */
export function disposalGainLoss(a: DepreciableAsset & { disposed_at: string }, proceedsMinor: number): { book_value_minor: number; gain_minor: number } {
  const { book_value_minor } = bookValueAt(a, periodKeyOf(a.disposed_at));
  return { book_value_minor, gain_minor: Math.round(proceedsMinor) - book_value_minor };
}

/** Next due date for recurring maintenance (from when it was done), or null for one-off work. */
export function nextMaintenanceDue(doneAt: string, intervalDays: number | null | undefined): string | null {
  if (!intervalDays || intervalDays <= 0) return null;
  return new Date(new Date(doneAt).getTime() + intervalDays * 86_400_000).toISOString();
}

/** Due within `withinDays` (or overdue) and not done. */
export function isMaintenanceDue(m: { due_at: string | null; done_at: string | null }, now = Date.now(), withinDays = 3): boolean {
  if (m.done_at || !m.due_at) return false;
  return new Date(m.due_at).getTime() <= now + withinDays * 86_400_000;
}

/* ── Code 128-B ─────────────────────────────────────────────────────────── */

/** Bar/space module widths for values 0..105, then STOP (index 106, 7 elements). */
// prettier-ignore
export const CODE128_PATTERNS: readonly string[] = [
  "212222","222122","222221","121223","121322","131222","122213","122312","132212","221213",
  "221312","231212","112232","122132","122231","113222","123122","123221","223211","221132",
  "221231","213212","223112","312131","311222","321122","321221","312212","322112","322211",
  "212123","212321","232121","111323","131123","131321","112313","132113","132311","211313",
  "231113","231311","112133","112331","132131","113123","113321","133121","313121","211331",
  "231131","213113","213311","213131","311123","311321","331121","312113","312311","332111",
  "314111","221411","431111","111224","111422","121124","121421","141122","141221","112214",
  "112412","122114","122411","142112","142211","241211","221114","413111","241112","134111",
  "111242","121142","121241","114212","124112","124211","411212","421112","421211","212141",
  "214121","412121","111143","111341","131141","114113","114311","411113","411311","113141",
  "114131","311141","411131","211412","211214","211232","2331112",
];
const START_B = 104;
const STOP = 106;

/** Code set B covers printable ASCII 32..126. */
export function code128Encodable(text: string): boolean {
  return text.length > 0 && text.length <= 48 && [...text].every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) <= 126);
}

/**
 * Encode `text` as Code 128-B: returns module widths alternating bar, space,
 * bar… (start, data, checksum, stop). Quiet zones are the caller's job.
 */
export function code128B(text: string): number[] {
  if (!code128Encodable(text)) throw new Error("Code 128-B supports 1–48 printable ASCII characters");
  const values = [...text].map((c) => c.charCodeAt(0) - 32);
  let sum = START_B;
  values.forEach((v, i) => (sum += v * (i + 1)));
  const codes = [START_B, ...values, sum % 103, STOP];
  return codes.flatMap((c) => CODE128_PATTERNS[c].split("").map(Number));
}
