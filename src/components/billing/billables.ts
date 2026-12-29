import type { ExpenseDTO } from "@/lib/finance/expenses";
import type { TimeEntryDTO } from "@/lib/finance/time";

/** Unbilled time and expenses as one list to choose from (client-safe). */

export interface ProjectName {
  id: string;
  name: string;
  contact_id: string | null;
}

export interface BillableRow {
  key: string;
  kind: "time" | "expense";
  id: string;
  title: string;
  date: string;
  minutes: number | null;
  amount_minor: number;
  project: ProjectName | null;
  /** Its text is long, so the server puts a shortened version on the invoice line. The record keeps the full text. */
  shortened: boolean;
}

/** The API takes at most this many of each kind at once. */
export const MAX_PER_KIND = 200;
/** An invoice holds at most this many lines (LineItemsSchema). */
export const MAX_INVOICE_LINES = 200;
/** A line holds 500 characters and the date, hours and rate need some of them. Only decides when to say it is shortened. */
const LONG_TITLE = 400;

/** Rows in the invoice's currency, newest first, and how many were left out because they are in another one. */
export function billableRows(time: readonly TimeEntryDTO[], expenses: readonly ExpenseDTO[], projects: readonly ProjectName[], currency: string): { rows: BillableRow[]; otherCurrency: number } {
  const cur = currency.toUpperCase();
  const byId = new Map(projects.map((p) => [p.id, p]));
  const projectOf = (r: { ref_kind: string | null; ref_id: string | null }) => (r.ref_kind === "project" && r.ref_id ? (byId.get(r.ref_id) ?? null) : null);
  const same = (r: { currency: string }) => r.currency.toUpperCase() === cur;
  const rows = [
    ...time.filter(same).map((t): Omit<BillableRow, "shortened"> => ({ key: `time:${t.id}`, kind: "time", id: t.id, title: t.description?.trim() || "Work", date: t.started_at, minutes: t.minutes, amount_minor: t.value_minor, project: projectOf(t) })),
    ...expenses.filter(same).map((e): Omit<BillableRow, "shortened"> => ({ key: `expense:${e.id}`, kind: "expense", id: e.id, title: [e.vendor, e.description].filter(Boolean).join(", ") || e.category, date: e.spent_at, minutes: null, amount_minor: e.total_minor, project: projectOf(e) })),
  ]
    .map((r): BillableRow => ({ ...r, shortened: r.title.length > LONG_TITLE }))
    .sort((a, b) => b.date.localeCompare(a.date));
  return { rows, otherCurrency: time.length + expenses.length - rows.length };
}

export function billablesBody(rows: readonly BillableRow[], chosen: ReadonlySet<string>): { timeEntryIds: string[]; expenseIds: string[] } {
  const ids = (kind: BillableRow["kind"]) => rows.filter((r) => r.kind === kind && chosen.has(r.key)).map((r) => r.id).slice(0, MAX_PER_KIND);
  return { timeEntryIds: ids("time"), expenseIds: ids("expense") };
}

/** What "Choose all" ticks: work with a price, as many as still fit on the invoice. */
export function chooseAll(rows: readonly BillableRow[], linesOnInvoice: number): string[] {
  return rows.filter((r) => r.amount_minor > 0).slice(0, Math.max(0, MAX_INVOICE_LINES - linesOnInvoice)).map((r) => r.key);
}
