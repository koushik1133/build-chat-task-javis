import { randomUUID } from "crypto";
import { query } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { zonedParts, zonedToUtc } from "@/lib/calendar/slots";
import type { Mapping } from "./mapping";
import type { ImportField, ImportTarget, NormalisedRow } from "./targets";
import { minorDigitsFor } from "@/lib/money/minor";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";
import { DEFAULT_CURRENCY } from "@/lib/i18n/format";

/**
 * Coerce, validate, de-duplicate and insert CSV rows for a target.
 * Money → integer minor units; dates → ISO; booleans → booleans.
 */

export interface ImportError {
  row: number; // 1-based data row (header excluded)
  field?: string;
  message: string;
}

/** One row as it will be saved, with what is wrong with it. Only the first few rows of a dry run carry one. */
export interface PreviewRow {
  row: number;
  /** ok: will be imported. skipped: left out (a problem listed beside it, or a duplicate). */
  status: "ok" | "skipped";
  /** Field label → value as it will be saved. */
  values: Record<string, string>;
  problems: string[];
}

export interface ImportResult {
  inserted: number;
  skipped: number;
  errors: ImportError[];
  rowCount: number;
  dryRun: boolean;
  jobId: string | null;
  /** A dry run shows the first rows exactly as they would be saved, so mistakes show before anything is written. */
  preview?: PreviewRow[];
}

export const MAX_IMPORT_ROWS = 20_000;
const MAX_ERRORS = 200;

// ── Coercion ─────────────────────────────────────────────────────────────────

/** "$1,234.56" → 123456; "1.234,56" → 123456; "(12.00)" → -1200; "12" → 1200. "1,200" JPY → 1200, "1.5" KWD → 1500. */
export function toMoneyMinor(raw: string, currency = "USD"): number | null {
  let v = raw.trim();
  if (!v) return null;
  let negative = false;
  if (/^\(.*\)$/.test(v)) {
    negative = true;
    v = v.slice(1, -1);
  }
  v = v.replace(/[^\d.,-]/g, "");
  if (v.startsWith("-")) {
    negative = !negative;
    v = v.slice(1);
  }
  if (!v) return null;
  const lastDot = v.lastIndexOf(".");
  const lastComma = v.lastIndexOf(",");
  const dots = (v.match(/\./g) ?? []).length;
  const commas = (v.match(/,/g) ?? []).length;
  let decimalSep: "." | "," | null;
  if (dots && commas) {
    decimalSep = lastDot > lastComma ? "." : ","; // the later separator is the decimal point
  } else if (commas) {
    // "12,50" → decimal; "1,234" / "1,234,567" → thousands
    decimalSep = commas === 1 && v.length - lastComma - 1 !== 3 ? "," : null;
  } else if (dots) {
    // "12.5" / "1234.56" → decimal; "1.234.567" → thousands
    decimalSep = dots === 1 ? "." : null;
  } else {
    decimalSep = null;
  }
  let major: string;
  let minor = "";
  if (decimalSep) {
    const at = v.lastIndexOf(decimalSep);
    major = v.slice(0, at).replace(/[.,]/g, "");
    minor = v.slice(at + 1).replace(/[.,]/g, "");
  } else {
    major = v.replace(/[.,]/g, "");
  }
  if (!/^\d*$/.test(major) || !/^\d*$/.test(minor)) return null;
  const digits = minorDigitsFor(currency);
  const cents = minor.padEnd(digits, "0").slice(0, digits);
  const extra = minor.slice(digits);
  let result = Number(major || "0") * 10 ** digits + Number(cents || "0");
  if (extra && Number(extra[0]) >= 5) result += 1; // round half up on the first decimal that does not fit
  if (!Number.isFinite(result)) return null;
  return negative ? -result : result;
}

export function toNumber(raw: string): number | null {
  const v = raw.trim().replace(/[,\s]/g, "");
  if (!v) return null;
  const num = Number(v);
  return Number.isFinite(num) ? num : null;
}

/** "18", "18%" or "7,5" as basis points (1800, 750). A comma here is a decimal point, never a thousands separator. */
export function toBasisPoints(raw: string): number | null {
  // "7,5" is a decimal; "1,000" is not one, and is refused rather than read as 1.
  const v = raw.replace(/[%\s]/g, "").replace(/^(\d+),(\d{1,2})$/, "$1.$2");
  if (!/^\d{1,3}(\.\d+)?$/.test(v)) return null;
  const pct = Number(v);
  return pct <= 100 ? Math.round(pct * 100) : null;
}

export function toBoolean(raw: string): boolean | null {
  const v = raw.trim().toLowerCase();
  if (!v) return null;
  if (["true", "yes", "y", "1", "done", "x", "complete", "completed", "checked", "on"].includes(v)) return true;
  if (["false", "no", "n", "0", "open", "incomplete", "todo", "unchecked", "off", "pending"].includes(v)) return false;
  return null;
}

/** A UTC instant, or null when a part is out of range: 31 February is a mistake, not 2 March. */
function utcExact(y: number, month: number, day: number, hh = 0, mm = 0, ss = 0): Date | null {
  const d = new Date(Date.UTC(y, month - 1, day, hh, mm, ss));
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day && hh < 24 && mm < 60 && ss < 60 ? d : null;
}

/** Normalise a date or datetime to ISO. Day-first is used when the first number cannot be a month. */
export function toIsoDate(raw: string, withTime: boolean): string | null {
  const v = raw.trim();
  if (!v) return null;
  let d: Date | null = null;
  const iso = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  const slash = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (iso) {
    const [, y, m, dd, hh, mm, ss] = iso;
    if (hh !== undefined && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(v)) {
      // No zone given: treat the wall clock as UTC (never the server's zone,
      // which would shift a date-only import to the previous/next day).
      d = utcExact(+y, +m, +dd, +hh, +mm, +(ss ?? 0));
    } else if (hh !== undefined) {
      d = utcExact(+y, +m, +dd) ? new Date(v) : null;
    } else {
      d = utcExact(+y, +m, +dd);
    }
  } else if (slash) {
    const [, a, b, yRaw, hh, mm, ss] = slash;
    const y = yRaw.length === 2 ? 2000 + +yRaw : +yRaw;
    let month = +a;
    let day = +b;
    if (month > 12 && day <= 12) [month, day] = [day, month];
    d = utcExact(y, month, day, +(hh ?? 0), +(mm ?? 0), +(ss ?? 0));
  } else {
    const t = Date.parse(v);
    if (!Number.isNaN(t)) d = new Date(t);
  }
  if (!d || Number.isNaN(d.getTime())) return null;
  return withTime ? d.toISOString() : d.toISOString().slice(0, 10);
}

/**
 * A date or time read as the workspace's own clock. A bare date is the end of that day, so work due "5 March" is not
 * late when the 5th begins. A time that names its zone is taken as it is.
 */
export function toLocalInstant(raw: string, timezone: string): string | null {
  let v = raw.trim();
  if (/\d:\d{2}.*(?:z|gmt|utc|[+-]\d{2}:?\d{2})$/i.test(v)) return toIsoDate(v, true);
  // Spreadsheets write 2:30 PM.
  v = v.replace(/(\d{1,2}):(\d{2})(:\d{2})?\s*([ap])\.?m\.?$/i, (_all, h: string, m: string, sec: string | undefined, half: string) => `${String((Number(h) % 12) + (half.toLowerCase() === "p" ? 12 : 0)).padStart(2, "0")}:${m}${sec ?? ""}`);
  const hasTime = /\d:\d{2}/.test(v);
  // "5 March 2026" is otherwise read in the server's zone.
  const wall = toIsoDate(/^\d{1,4}[/.-]\d/.test(v) ? v : `${v} UTC`, true);
  if (!wall) return null;
  const d = new Date(wall);
  const minute = hasTime ? d.getUTCHours() * 60 + d.getUTCMinutes() : 23 * 60 + 59;
  return zonedToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), minute, timezone).toISOString();
}

export function toTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,;|]/)
        .map((t) => t.trim())
        .filter(Boolean)
    )
  ).slice(0, 50);
}

export function coerceValue(raw: string, field: ImportField, currency = "USD", timezone = "UTC"): { value: NormalisedRow[string]; error?: string } {
  // Our own CSV export puts an apostrophe before = + - @ so a spreadsheet will not run the cell; take it off again.
  const v = (raw ?? "").trim().replace(/^'(?=[=+\-@])/, "");
  if (v === "") return { value: null };
  switch (field.type) {
    case "string":
      return { value: v.slice(0, 5000) };
    case "email": {
      const e = v.toLowerCase();
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? { value: e } : { value: null, error: `"${v}" is not an email address` };
    }
    case "phone": {
      const digits = v.replace(/[^\d+]/g, "");
      return digits.length >= 6 ? { value: v.slice(0, 40) } : { value: null, error: `"${v}" is not a phone number` };
    }
    case "number": {
      const num = toNumber(v);
      return num === null ? { value: null, error: `"${v}" is not a number` } : { value: num };
    }
    case "money": {
      const minor = toMoneyMinor(v, currency);
      return minor === null ? { value: null, error: `"${v}" is not an amount` } : { value: minor };
    }
    case "percent": {
      const bp = toBasisPoints(v);
      return bp === null ? { value: null, error: `"${v}" is not a percentage from 0 to 100` } : { value: bp };
    }
    case "boolean": {
      const b = toBoolean(v);
      return b === null ? { value: null, error: `"${v}" is not yes/no` } : { value: b };
    }
    case "date":
    case "datetime": {
      const isoDate = field.localTime ? toLocalInstant(v, timezone) : toIsoDate(v, field.type === "datetime");
      return isoDate === null ? { value: null, error: `"${v}" is not a date` } : { value: isoDate };
    }
    case "enum": {
      const match = field.values?.find((o) => o.toLowerCase() === v.toLowerCase());
      if (match) return { value: match };
      const alias = field.aliases?.[v.toLowerCase()];
      if (alias) return { value: alias };
      // Loose match: "Customer (active)" → customer
      const loose = field.values?.find((o) => v.toLowerCase().includes(o.toLowerCase()));
      return loose ? { value: loose } : { value: null, error: `"${v}" is not one of ${field.values?.join(", ")}` };
    }
    case "tags":
      return { value: toTags(v) };
    default:
      return { value: v };
  }
}

// ── Run ──────────────────────────────────────────────────────────────────────

export function dedupeKeyFor(row: NormalisedRow, target: ImportTarget): string | null {
  if (target.dedupeKey.length === 0) return null;
  const parts = target.dedupeKey.map((k) => {
    const v = row[k];
    if (v === null || v === undefined) return "";
    return Array.isArray(v) ? v.join(",") : String(v);
  });
  if (parts.every((p) => p.trim() === "")) return target.fallbackKey?.of(row) ?? null;
  return parts.join("|").toLowerCase();
}

/** Keep only defaults that name a real enum field of the target and one of its allowed values. */
export function cleanDefaults(target: ImportTarget, defaults: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(defaults ?? {})) {
    const field = target.fields.find((f) => f.key === k);
    const match = field?.type === "enum" ? field.values?.find((o) => o.toLowerCase() === String(v).trim().toLowerCase()) : undefined;
    if (match) out[k] = match;
  }
  return out;
}

/** A value the way the owner will see it after the import. */
function displayValue(v: NormalisedRow[string] | undefined, field: ImportField, currency: string, timezone: string): string {
  if (v === null || v === undefined || v === "") return "";
  if (field.type === "money" && typeof v === "number") return `${(v / 10 ** minorDigitsFor(currency)).toFixed(minorDigitsFor(currency))} ${currency}`;
  if (field.type === "percent" && typeof v === "number") return `${v / 100}%`;
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (field.localTime && typeof v === "string") {
    const p = zonedParts(new Date(v), timezone);
    return `${p.year}-${[p.month, p.day].map((x) => String(x).padStart(2, "0")).join("-")} ${[p.hour, p.minute].map((x) => String(x).padStart(2, "0")).join(":")}`;
  }
  if (field.type === "datetime" && typeof v === "string") return v.slice(0, 16).replace("T", " ");
  return String(v).slice(0, 80);
}

export interface RunImportOptions {
  /**
   * Values for fields a row leaves empty (field key → value), for example `{ lifecycle: "customer" }` when the file
   * is a customer list. Only enum fields of the target, and only values that field allows; anything else is ignored.
   */
  defaults?: Record<string, string>;
  /** How many leading rows a dry run reports in `preview` (default 8). */
  previewRows?: number;
  dryRun?: boolean;
  actorId?: string | null;
  fileName?: string | null;
  /** Skip the import_jobs row (tests). */
  recordJob?: boolean;
}

export async function runImport(
  dataId: string,
  target: ImportTarget,
  headers: string[],
  rows: string[][],
  mapping: Mapping,
  opts: RunImportOptions = {}
): Promise<ImportResult> {
  const dryRun = opts.dryRun ?? false;
  const errors: ImportError[] = [];
  const pushError = (e: ImportError) => {
    if (errors.length < MAX_ERRORS) errors.push(e);
  };

  if (rows.length > MAX_IMPORT_ROWS) {
    return { inserted: 0, skipped: 0, rowCount: rows.length, dryRun, jobId: null, errors: [{ row: 0, message: `Too many rows (max ${MAX_IMPORT_ROWS}).` }] };
  }

  const headerIndex = new Map(headers.map((h, i) => [h, i] as const));
  const fieldToIndex: Array<{ field: ImportField; index: number }> = [];
  for (const field of target.fields) {
    const header = mapping[field.key];
    if (!header) continue;
    const index = headerIndex.get(header);
    if (index === undefined) {
      pushError({ row: 0, field: field.key, message: `Mapped header "${header}" is not in the file.` });
      continue;
    }
    fieldToIndex.push({ field, index });
  }
  const missingRequired = target.fields.filter((f) => f.required && !mapping[f.key]);
  const oneOf = target.requireOneOf;
  const oneOfMissing = Boolean(oneOf && !oneOf.fields.some((k) => mapping[k]));
  if (missingRequired.length || oneOfMissing) {
    const names = [...missingRequired.map((f) => f.label), ...(oneOfMissing && oneOf ? [`${oneOf.label} (map Full name, or First name and Last name)`] : [])];
    return {
      inserted: 0,
      skipped: 0,
      rowCount: rows.length,
      dryRun,
      jobId: null,
      errors: [{ row: 0, message: `Required field(s) not mapped: ${names.join(", ")}.` }, ...errors],
    };
  }

  if (!(await tableExists(target.table))) {
    return {
      inserted: 0,
      skipped: 0,
      rowCount: rows.length,
      dryRun,
      jobId: null,
      errors: [{ row: 0, message: `The ${target.label} table is not available in this workspace yet (migration ${target.table} missing).` }],
    };
  }

  let existing = new Set<string>();
  try {
    existing = await target.existingKeys(dataId);
  } catch (err) {
    console.warn(`[import] could not load existing ${target.key} keys:`, err instanceof Error ? err.message : err);
  }

  // Amounts typed without a currency column are in the workspace currency (looked up only when the target has money).
  const hasCurrencyField = target.fields.some((f) => f.key === "currency");
  const workspaceCurrency = hasCurrencyField || target.fields.some((f) => f.type === "money") ? await getWorkspaceCurrency(dataId) : DEFAULT_CURRENCY;

  const context = await target.context?.(dataId);
  const zone = (context as { timezone?: unknown } | undefined)?.timezone;
  const timezone = typeof zone === "string" ? zone : "UTC";

  const defaults = cleanDefaults(target, opts.defaults);
  const previewLimit = dryRun ? Math.max(0, Math.min(25, opts.previewRows ?? 8)) : 0;
  const preview: PreviewRow[] = [];
  const seen = new Set<string>();
  // Keep the original 1-based CSV row number with each valid row: once skipped
  // rows are removed, an index into `valid` is no longer the file row.
  const valid: Array<{ row: NormalisedRow; rowNo: number }> = [];
  let skipped = 0;

  rows.forEach((raw, i) => {
    const rowNo = i + 1;
    const row: NormalisedRow = {};
    const problems: string[] = [];
    let bad = false;
    const currencyAt = fieldToIndex.find((f) => f.field.key === "currency");
    const code = currencyAt ? (raw[currencyAt.index] ?? "").trim().toUpperCase() : "";
    const currency = /^[A-Z]{3}$/.test(code) ? code : workspaceCurrency;
    const report = (e: ImportError) => {
      pushError(e);
      problems.push(e.message);
    };
    for (const { field, index } of fieldToIndex) {
      const { value, error } = coerceValue(raw[index] ?? "", field, currency, timezone);
      if (error) {
        report({ row: rowNo, field: field.key, message: error });
        if (field.required) bad = true;
        continue;
      }
      row[field.key] = value;
    }
    if (hasCurrencyField) row.currency = currency;
    target.prepare?.(row, context, (field, message) => report({ row: rowNo, field, message }));
    // A file that says nothing about a field gets the owner's choice (e.g. "these are existing customers").
    for (const [k, v] of Object.entries(defaults)) if (row[k] === null || row[k] === undefined) row[k] = v;
    for (const field of target.fields) {
      if (field.required && (row[field.key] === null || row[field.key] === undefined)) {
        report({ row: rowNo, field: field.key, message: `${field.label} is required.` });
        bad = true;
      }
    }
    if (oneOf && !oneOf.fields.some((k) => row[k] !== null && row[k] !== undefined && row[k] !== "")) {
      report({ row: rowNo, field: oneOf.fields[0], message: `${oneOf.label} is required.` });
      bad = true;
    }
    let status: PreviewRow["status"] = "ok";
    if (bad) {
      skipped++;
      status = "skipped";
    } else {
      const key = dedupeKeyFor(row, target);
      const by = target.fallbackKey && key === target.fallbackKey.of(row) ? target.fallbackKey.label : target.dedupeLabel ?? target.dedupeKey.join("+");
      if ((key && existing.has(key)) || target.alsoExisting?.(row).some((k) => existing.has(k))) {
        skipped++;
        report({ row: rowNo, message: `Duplicate of an existing record (${by}).` });
        status = "skipped";
      } else if (key && seen.has(key)) {
        skipped++;
        report({ row: rowNo, message: `Duplicate within the file (${by}).` });
        status = "skipped";
      } else {
        if (key) seen.add(key);
        valid.push({ row, rowNo });
      }
    }
    if (preview.length < previewLimit) {
      const values: Record<string, string> = {};
      for (const f of target.fields) {
        const shown = displayValue(row[f.key], f, currency, timezone);
        // Joined or defaulted values show too; a column the file never had is left out to keep the table narrow.
        if (shown && (mapping[f.key] || row[f.key] !== undefined)) values[f.label] = shown;
      }
      preview.push({ row: rowNo, status, values, problems });
    }
  });

  let inserted = 0;
  if (!dryRun && valid.length) {
    // Chunked inserts; on a chunk failure fall back to per-row so errors are attributable.
    const CHUNK = 100;
    for (let i = 0; i < valid.length; i += CHUNK) {
      const slice = valid.slice(i, i + CHUNK);
      try {
        await target.insert(dataId, slice.map((v) => v.row));
        inserted += slice.length;
      } catch {
        for (const { row, rowNo } of slice) {
          try {
            await target.insert(dataId, [row]);
            inserted++;
          } catch (err) {
            skipped++;
            pushError({ row: rowNo, message: `Insert failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}` });
          }
        }
      }
    }
  } else if (dryRun) {
    inserted = valid.length; // "would insert"
  }

  let jobId: string | null = null;
  if (opts.recordJob !== false) {
    jobId = randomUUID();
    const status = dryRun ? "dry_run" : errors.some((e) => e.row === 0) ? "failed" : "done";
    await query(
      `INSERT INTO import_jobs (id, user_id, actor_id, target, status, dry_run, row_count, inserted, skipped, error_count, mapping, errors, file_name)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [
        jobId,
        dataId,
        opts.actorId ?? null,
        target.key,
        status,
        dryRun,
        rows.length,
        inserted,
        skipped,
        errors.length,
        JSON.stringify(mapping),
        JSON.stringify(errors.slice(0, 50)),
        opts.fileName ?? null,
      ]
    ).catch((err) => {
      console.warn("[import] could not record import job:", err instanceof Error ? err.message : err);
      jobId = null;
    });
  }

  return { inserted, skipped, errors, rowCount: rows.length, dryRun, jobId, ...(dryRun ? { preview } : {}) };
}

export interface ImportJobRow {
  id: string;
  target: string;
  status: string;
  dry_run: boolean;
  row_count: number;
  inserted: number;
  skipped: number;
  error_count: number;
  file_name: string | null;
  created_at: string;
}

export async function listImportJobs(dataId: string, limit = 50): Promise<ImportJobRow[]> {
  return query<ImportJobRow>(
    `SELECT id, target, status, dry_run, row_count, inserted, skipped, error_count, file_name, created_at
       FROM import_jobs WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`,
    [dataId, Math.max(1, Math.min(200, limit))]
  );
}
