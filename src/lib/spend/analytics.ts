import { query } from "@/lib/dsql";

/** Spend analytics: approved spend by category / staff / project, plus the pipeline (awaiting approval / payment). */

export interface Bucket {
  key: string;
  label: string;
  currency: string;
  total_minor: number;
  count: number;
}

export interface SpendAnalytics {
  from: string;
  to: string;
  by_category: Bucket[];
  by_staff: Bucket[];
  by_project: Bucket[];
  pipeline: Array<{ status: string; currency: string; total_minor: number; claims: number }>;
}

type Row = { key: string | null; label: string | null; currency: string; total: string | number; n: string | number };
const toBuckets = (rows: Row[], fallback: string): Bucket[] =>
  rows.map((r) => ({ key: r.key ?? "none", label: r.label ?? fallback, currency: r.currency, total_minor: Number(r.total), count: Number(r.n) })).sort((a, b) => b.total_minor - a.total_minor);

export async function spendAnalytics(dataId: string, range: { from: string; to: string }): Promise<SpendAnalytics> {
  const base = `FROM expense_claim_items i JOIN expense_claims c ON c.id = i.claim_id AND c.user_id = i.user_id
    WHERE i.user_id = $1 AND i.status = 'approved' AND c.status IN ('approved','paid') AND i.spent_on >= $2::date AND i.spent_on <= $3::date`;
  const p = [dataId, range.from, range.to];
  const [cat, staff, project, pipeline] = await Promise.all([
    query<Row>(`SELECT i.category AS key, i.category AS label, c.currency, SUM(i.amount_minor) AS total, COUNT(*) AS n ${base} GROUP BY i.category, c.currency LIMIT 200`, p),
    query<Row>(
      `SELECT COALESCE(c.staff_id, c.claimant_user_id) AS key, MAX(s.display_name) AS label, c.currency, SUM(i.amount_minor) AS total, COUNT(*) AS n
         FROM expense_claim_items i JOIN expense_claims c ON c.id = i.claim_id AND c.user_id = i.user_id LEFT JOIN staff_profiles s ON s.id = c.staff_id AND s.user_id = c.user_id
        WHERE i.user_id = $1 AND i.status = 'approved' AND c.status IN ('approved','paid') AND i.spent_on >= $2::date AND i.spent_on <= $3::date
        GROUP BY COALESCE(c.staff_id, c.claimant_user_id), c.currency LIMIT 200`,
      p
    ),
    query<Row>(
      `SELECT i.project_id AS key, MAX(pr.name) AS label, c.currency, SUM(i.amount_minor) AS total, COUNT(*) AS n
         FROM expense_claim_items i JOIN expense_claims c ON c.id = i.claim_id AND c.user_id = i.user_id LEFT JOIN projects pr ON pr.id = i.project_id AND pr.user_id = i.user_id
        WHERE i.user_id = $1 AND i.status = 'approved' AND c.status IN ('approved','paid') AND i.spent_on >= $2::date AND i.spent_on <= $3::date AND i.project_id IS NOT NULL
        GROUP BY i.project_id, c.currency LIMIT 200`,
      p
    ).catch(() => [] as Row[]),
    query<{ status: string; currency: string; total: string | number; n: string | number }>(
      `SELECT status, currency, SUM(CASE WHEN status = 'submitted' THEN total_minor ELSE reimbursable_minor END) AS total, COUNT(*) AS n FROM expense_claims
        WHERE user_id = $1 AND (status = 'submitted' OR (status = 'approved' AND reimbursable_minor > 0)) GROUP BY status, currency`,
      [dataId]
    ),
  ]);
  return {
    from: range.from,
    to: range.to,
    by_category: toBuckets(cat, "Uncategorised"),
    by_staff: toBuckets(staff, "Unknown"),
    by_project: toBuckets(project, "No project"),
    pipeline: pipeline.map((r) => ({ status: r.status, currency: r.currency, total_minor: Number(r.total), claims: Number(r.n) })),
  };
}
