import { resolveDataset } from "@/lib/reports/query";
import { getSavedReportById } from "@/lib/reports/store";
import { definitionOf, getAutomation } from "./store";
import type { AutomationRunDTO, Step } from "./types";

/**
 * Automation steps run with the workspace's authority, not the signed-in person's. So someone who cannot open Books
 * and bank must not be able to build, change or start an automation that reaches the ledger, or read what one returned.
 */

export type BooksLevel = "view" | "edit" | null;

/** Books tools that only read. Any other `books.*` tool changes the books. */
const BOOKS_READ_TOOLS = new Set(["books.pnl", "books.balance_sheet", "books.account_balance", "books.bank_feeds"]);

export const BOOKS_FORBIDDEN = { error: "forbidden", detail: "This automation uses Books and bank, which your role cannot open." };
const HIDDEN = "Hidden: this automation reads Books and bank.";

const templated = (v: unknown) => typeof v === "string" && v.includes("{{");

/** Does a `reports.run` step read a ledger dataset? A dataset only known at run time counts as yes. */
async function reportReadsBooks(dataId: string, input: Record<string, unknown>): Promise<boolean> {
  if (typeof input.spec === "string") return true;
  let dataset: unknown = (input.spec as { dataset?: unknown } | undefined)?.dataset;
  if (input.report_id) {
    if (templated(input.report_id)) return true;
    dataset = (await getSavedReportById(dataId, String(input.report_id)))?.spec.dataset;
  }
  if (typeof dataset !== "string") return false;
  if (templated(dataset)) return true;
  return (await resolveDataset(dataId, dataset))?.area === "books";
}

/** The Books and bank access a person needs to handle these steps, or null when the steps never touch the ledger. */
export async function booksAccessNeeded(dataId: string, steps: readonly Step[]): Promise<BooksLevel> {
  let level: BooksLevel = null;
  for (const step of steps) {
    if (step.kind !== "tool") continue;
    const { tool, input } = step.config;
    if (tool.startsWith("books.")) {
      if (!BOOKS_READ_TOOLS.has(tool)) return "edit";
      level = "view";
    } else if (tool === "reports.run" && (await reportReadsBooks(dataId, input ?? {}))) {
      level = "view";
    }
  }
  return level;
}

/** True when `can` is not enough for these steps. */
export async function booksBlocked(dataId: string, steps: readonly Step[], can: (area: "books", edit?: boolean) => boolean): Promise<boolean> {
  if (can("books", true)) return false;
  const level = await booksAccessNeeded(dataId, steps);
  return level === "edit" || (level === "view" && !can("books"));
}

/**
 * For readers without Books and bank: keep each run's status and timing, drop what the steps returned. An automation
 * that cannot be checked is hidden.
 */
export async function hideBooksRuns<T extends Pick<AutomationRunDTO, "automation_id" | "step_results" | "error"> & { context?: unknown }>(dataId: string, runs: T[]): Promise<T[]> {
  const needs = new Map<string, boolean>();
  for (const id of new Set(runs.map((r) => r.automation_id))) {
    try {
      const row = await getAutomation(dataId, id);
      needs.set(id, row ? (await booksAccessNeeded(dataId, definitionOf(row).steps)) !== null : true);
    } catch {
      needs.set(id, true);
    }
  }
  return runs.map((run) => {
    if (!needs.get(run.automation_id)) return run;
    return {
      ...run,
      ...(run.context === undefined ? {} : { context: null }),
      step_results: run.step_results.map((s) => ({ ...s, summary: HIDDEN, output: undefined, error: s.error ? HIDDEN : undefined })),
      error: run.error ? HIDDEN : run.error,
    };
  });
}
