export function plainAddColumn(sql: string): string;
export function supersededStatements(statements: readonly string[]): Set<number>;
export function countsAsApplied(sql: string, error: string): boolean;
export function plainIndex(sql: string): string;
export function statementFor(sql: string, local: boolean): string;
export function batchLimit(sql: string): number | null;
export function connectionLost(err: unknown): boolean;
export function indexTarget(sql: string): string | null;

export interface UpgradeRun {
  applied: number;
  skipped: number;
  failed: Array<{ statement: string; error: string }>;
  /** Indexes the database is still building. They are checked, and recorded, by the next run. */
  building: number;
  remaining: number;
  total: number;
  budgetExhausted: boolean;
}
export function applyStatements(opts: {
  entries: ReadonlyArray<{ sql: string; base: boolean }>;
  hashOf: (sql: string) => string;
  query: (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>;
  local: boolean;
  tableExists: (name: string) => Promise<boolean>;
  deadline?: number;
  stallMs?: number;
  pollMs?: number;
  log?: (kind: "applied" | "skipped" | "failed", sql: string, error?: string) => void;
}): Promise<UpgradeRun>;

export function lockPublicAccess(query: (sql: string, params?: unknown[]) => Promise<Array<Record<string, unknown>>>): Promise<number | null>;
