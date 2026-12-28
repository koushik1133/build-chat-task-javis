import { query, queryOne, withRetry } from "@/lib/dsql";

/**
 * Per-org sequential document numbers ("Q-000001", "INV-000001").
 *
 * No sequences in DSQL, so we read the counter and do a conditional UPDATE
 * (WHERE next_value = old). A lost race yields zero rows or an OC conflict;
 * either way we retry via withRetry.
 */

export type DocKind = "quote" | "invoice" | "credit_note" | "purchase_order" | "supplier_bill" | "order" | "transfer" | "pos_sale" | "production_order" | "job" | "contract" | "certificate" | "lease" | "stay" | "hire" | "rest_tab";

const PREFIX: Record<DocKind, string> = { quote: "Q", invoice: "INV", credit_note: "CN", purchase_order: "PO", supplier_bill: "BILL", order: "ORD", transfer: "TRF", pos_sale: "POS", production_order: "MO", job: "JOB", contract: "CTR", certificate: "CERT", lease: "LSE", stay: "STY", hire: "HIR", rest_tab: "TAB" };

/** `prefix` overrides the default (org numbering settings); invalid values fall back. */
export function formatDocNumber(kind: DocKind, n: number, prefix?: string | null): string {
  const p = prefix && /^[A-Z0-9]{1,8}$/.test(prefix) ? prefix : PREFIX[kind];
  return `${p}-${String(n).padStart(6, "0")}`;
}

class CounterRace extends Error {
  code = "40001";
  constructor() {
    super("doc counter race (OC000)");
  }
}

export async function nextDocNumber(dataId: string, kind: DocKind, prefix?: string | null): Promise<string> {
  return withRetry(async () => {
    const row = await queryOne<{ next_value: number | string }>(
      `SELECT next_value FROM doc_counters WHERE user_id = $1 AND kind = $2`,
      [dataId, kind]
    );
    if (!row) {
      // First document for this org/kind: claim 1, reserve 2.
      const inserted = await query<{ user_id: string }>(
        `INSERT INTO doc_counters (user_id, kind, next_value) VALUES ($1, $2, 2)
         ON CONFLICT (user_id, kind) DO NOTHING RETURNING user_id`,
        [dataId, kind]
      );
      if (inserted.length === 0) throw new CounterRace();
      return formatDocNumber(kind, 1, prefix);
    }
    const old = Number(row.next_value);
    const updated = await query<{ user_id: string }>(
      `UPDATE doc_counters SET next_value = $3 WHERE user_id = $1 AND kind = $2 AND next_value = $4 RETURNING user_id`,
      [dataId, kind, old + 1, old]
    );
    if (updated.length === 0) throw new CounterRace();
    return formatDocNumber(kind, old, prefix);
  }, 6);
}
