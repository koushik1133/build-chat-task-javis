import { randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { notFound, PropertyError } from "./errors";
import { isPeriodKey, splitByShare, todayIn } from "./pure";
import { iso, listOwnership, parseJson, requireProperty, type Ts } from "./store";
import { minorToText } from "@/lib/money/minor";

/**
 * Owner statements, cash basis: what tenants and guests paid in the month, less the management fee and
 * the repairs billed to the owner, split by ownership share. Finalising moves the net from income to
 * "owed to owners" in the ledger; a payout clears it. Anything unpaid (or a negative month) is carried
 * into the next statement.
 */

export interface StatementSourceLine {
  kind: "rent" | "stay" | "maintenance";
  label: string;
  date: string;
  amount_minor: number;
  /** Payment a refund belongs to: what earlier closed months already took off is not taken off again. */
  ref?: string;
}
export interface OwnerStatementDTO {
  id: string;
  owner_id: string;
  owner_name: string;
  owner_email: string | null;
  property_id: string;
  property_name: string;
  period_key: string;
  currency: string;
  share_bp: number;
  collected_minor: number;
  fee_minor: number;
  costs_minor: number;
  net_minor: number;
  opening_minor: number;
  payable_minor: number;
  lines: StatementSourceLine[];
  status: "final" | "paid" | "carried";
  payout: { amount_minor: number; method: string; reference: string | null; paid_on: string } | null;
  created_at: string;
}

function periodBounds(key: string): { from: string; to: string } {
  const [y, m] = key.split("-").map(Number);
  return { from: `${key}-01`, to: new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10) };
}

const nextPeriod = (key: string): string => periodBounds(key).to.slice(0, 7);

async function sources(dataId: string, propertyId: string, currency: string, period: string): Promise<StatementSourceLine[]> {
  const { from, to } = periodBounds(period);
  const [pays, refunds, stayPays, stayRefunds, costs] = await Promise.all([
    query<{ label: string; at: string; amount: string }>(
      `SELECT ch.description AS label, to_char(p.created_at, 'YYYY-MM-DD') AS at, p.amount_minor AS amount FROM invoice_payments p JOIN prop_charges ch ON ch.invoice_id = p.invoice_id
        WHERE ch.user_id = $1 AND ch.property_id = $2 AND ch.currency = $3 AND ch.kind <> 'maintenance' AND p.status = 'succeeded' AND p.created_at >= $4::date AND p.created_at < $5::date ORDER BY p.created_at ASC LIMIT 2000`,
      [dataId, propertyId, currency, from, to]
    ),
    query<{ id: string; label: string; at: string; amount: string }>(
      `SELECT p.id, ch.description AS label, to_char(p.refunded_at, 'YYYY-MM-DD') AS at, p.refunded_minor AS amount FROM invoice_payments p JOIN prop_charges ch ON ch.invoice_id = p.invoice_id
        WHERE ch.user_id = $1 AND ch.property_id = $2 AND ch.currency = $3 AND ch.kind <> 'maintenance' AND p.refunded_minor > 0 AND p.refunded_at >= $4::date AND p.refunded_at < $5::date LIMIT 2000`,
      [dataId, propertyId, currency, from, to]
    ),
    query<{ label: string; at: string; amount: string; quote: string | null; total: string }>(
      `SELECT s.code AS label, to_char(p.created_at, 'YYYY-MM-DD') AS at, p.amount_minor AS amount, s.quote, s.total_minor AS total FROM invoice_payments p JOIN prop_stays s ON s.invoice_id = p.invoice_id
        WHERE s.user_id = $1 AND s.property_id = $2 AND s.currency = $3 AND p.status = 'succeeded' AND p.created_at >= $4::date AND p.created_at < $5::date ORDER BY p.created_at ASC LIMIT 2000`,
      [dataId, propertyId, currency, from, to]
    ),
    query<{ id: string; label: string; at: string; amount: string; quote: string | null; total: string }>(
      `SELECT p.id, s.code AS label, to_char(p.refunded_at, 'YYYY-MM-DD') AS at, p.refunded_minor AS amount, s.quote, s.total_minor AS total FROM invoice_payments p JOIN prop_stays s ON s.invoice_id = p.invoice_id
        WHERE s.user_id = $1 AND s.property_id = $2 AND s.currency = $3 AND p.refunded_minor > 0 AND p.refunded_at >= $4::date AND p.refunded_at < $5::date LIMIT 2000`,
      [dataId, propertyId, currency, from, to]
    ),
    query<{ label: string; at: string; amount: string }>(
      `SELECT title AS label, to_char(completed_at, 'YYYY-MM-DD') AS at, cost_minor AS amount FROM prop_maintenance WHERE user_id = $1 AND property_id = $2 AND currency = $3 AND status = 'done' AND bill_to = 'owner' AND cost_minor > 0 AND completed_at >= $4::date AND completed_at < $5::date ORDER BY completed_at ASC LIMIT 2000`,
      [dataId, propertyId, currency, from, to]
    ),
  ]);
  // Taxes and levies collected from guests are not the owner's money.
  const net = (amount: number, quote: string | null, total: number): number => {
    const q = parseJson<{ tax_minor?: number; levy_minor?: number }>(quote, {});
    const passthrough = Number(q.tax_minor ?? 0) + Number(q.levy_minor ?? 0);
    return total > 0 ? Math.round((amount * Math.max(0, total - passthrough)) / total) : amount;
  };
  // `refunded_minor` is a running total: a payment refunded in two months shows each month only its own part.
  const done = new Map<string, number>();
  if (refunds.length + stayRefunds.length > 0) {
    const closed = await query<{ lines: string | null }>(`SELECT MAX(lines) AS lines FROM prop_owner_statements WHERE user_id = $1 AND property_id = $2 AND period_key < $3 GROUP BY period_key`, [dataId, propertyId, period]);
    for (const c of closed) for (const l of parseJson<StatementSourceLine[]>(c.lines, [])) if (l.ref) done.set(l.ref, (done.get(l.ref) ?? 0) - l.amount_minor);
  }
  const refundLine = (kind: "rent" | "stay", label: string, r: { id: string; at: string }, amount: number): StatementSourceLine[] => {
    const left = amount - (done.get(r.id) ?? 0);
    return left > 0 ? [{ kind, label, date: r.at, amount_minor: -left, ref: r.id }] : [];
  };
  return [
    ...pays.map((r) => ({ kind: "rent" as const, label: r.label ?? "Rent", date: r.at, amount_minor: Number(r.amount) })),
    ...refunds.flatMap((r) => refundLine("rent", `Refund: ${r.label ?? "Rent"}`, r, Number(r.amount))),
    ...stayPays.map((r) => ({ kind: "stay" as const, label: `Stay ${r.label}`, date: r.at, amount_minor: net(Number(r.amount), r.quote, Number(r.total)) })),
    ...stayRefunds.flatMap((r) => refundLine("stay", `Refund: stay ${r.label}`, r, net(Number(r.amount), r.quote, Number(r.total)))),
    ...costs.map((r) => ({ kind: "maintenance" as const, label: r.label, date: r.at, amount_minor: -Number(r.amount) })),
  ].sort((a, b) => (a.date < b.date ? -1 : 1));
}

export interface OwnerPreview {
  property_id: string;
  period_key: string;
  currency: string;
  collected_minor: number;
  fee_minor: number;
  costs_minor: number;
  lines: StatementSourceLine[];
  owners: Array<{ owner_id: string; name: string; share_bp: number; collected_minor: number; fee_minor: number; costs_minor: number; net_minor: number }>;
}

export async function previewStatements(dataId: string, propertyId: string, period: string): Promise<OwnerPreview> {
  if (!isPeriodKey(period)) throw new PropertyError("invalid", "Expected a month as YYYY-MM");
  const p = await requireProperty(dataId, propertyId);
  const [lines, owners] = await Promise.all([sources(dataId, propertyId, p.currency, period), listOwnership(dataId, propertyId)]);
  const collected = lines.filter((l) => l.kind !== "maintenance").reduce((a, l) => a + l.amount_minor, 0);
  const costs = -lines.filter((l) => l.kind === "maintenance").reduce((a, l) => a + l.amount_minor, 0);
  const fee = collected > 0 ? Math.round((collected * p.mgmt_fee_bp) / 10_000) : 0;
  const shares = owners.map((o) => ({ id: o.owner_id, share_bp: o.share_bp }));
  const [c, f, k] = [splitByShare(collected, shares), splitByShare(fee, shares), splitByShare(costs, shares)];
  return {
    property_id: propertyId, period_key: period, currency: p.currency, collected_minor: collected, fee_minor: fee, costs_minor: costs, lines,
    owners: owners.map((o) => {
      const collected_minor = c.get(o.owner_id) ?? 0;
      const fee_minor = f.get(o.owner_id) ?? 0;
      const costs_minor = k.get(o.owner_id) ?? 0;
      return { owner_id: o.owner_id, name: o.name, share_bp: o.share_bp, collected_minor, fee_minor, costs_minor, net_minor: collected_minor - fee_minor - costs_minor };
    }),
  };
}

/** Close a finished month for a property: one statement per owner, once. */
export async function finaliseStatements(dataId: string, propertyId: string, period: string, actor: string, now: Date = new Date()): Promise<OwnerStatementDTO[]> {
  const p = await requireProperty(dataId, propertyId);
  if (!isPeriodKey(period)) throw new PropertyError("invalid", "Expected a month as YYYY-MM");
  if (period >= todayIn(p.timezone, now).slice(0, 7) || period >= now.toISOString().slice(0, 7)) throw new PropertyError("period_open", "The month has to be over first", 409);
  const prev = await previewStatements(dataId, propertyId, period);
  if (prev.owners.length === 0) throw new PropertyError("no_owners", "Add the owners and their shares first", 409);
  // A later month closes the door on an earlier one, so money in a skipped month would never reach the owners.
  const last = await queryOne<{ k: string | null }>(`SELECT MAX(period_key) AS k FROM prop_owner_statements WHERE user_id = $1 AND property_id = $2 AND period_key < $3`, [dataId, propertyId, period]);
  for (let m = last?.k ? nextPeriod(last.k) : period; m < period; m = nextPeriod(m)) {
    if ((await sources(dataId, propertyId, p.currency, m)).length > 0) throw new PropertyError("earlier_month_open", `Close ${m} first`, 409, { period: m });
  }
  const ids: string[] = [];
  await withRetry(() =>
    transaction(async (c) => {
      ids.length = 0;
      await c.query(`UPDATE prop_properties SET owners_version = owners_version + 1 WHERE id = $1 AND user_id = $2`, [propertyId, dataId]);
      const done = await c.query(`SELECT id FROM prop_owner_statements WHERE user_id = $1 AND property_id = $2 AND period_key >= $3 LIMIT 1`, [dataId, propertyId, period]);
      if ((done.rowCount ?? 0) > 0) throw new PropertyError("already_final", "This month (or a later one) is already closed for the property", 409);
      for (const o of prev.owners) {
        const carried = await c.query<{ payable_minor: string }>(`UPDATE prop_owner_statements SET status = 'carried', updated_at = NOW() WHERE user_id = $1 AND property_id = $2 AND owner_id = $3 AND status = 'final' RETURNING payable_minor`, [dataId, propertyId, o.owner_id]);
        const opening = carried.rows.reduce((a, r) => a + Number(r.payable_minor), 0);
        const id = randomUUID();
        ids.push(id);
        await c.query(
          `INSERT INTO prop_owner_statements (id, user_id, owner_id, property_id, period_key, currency, share_bp, collected_minor, fee_minor, costs_minor, net_minor, opening_minor, payable_minor, lines, status, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'final',$15)`,
          [id, dataId, o.owner_id, propertyId, period, prev.currency, o.share_bp, o.collected_minor, o.fee_minor, o.costs_minor, o.net_minor, opening, opening + o.net_minor, JSON.stringify([...prev.lines.filter((l) => l.ref), ...prev.lines.filter((l) => !l.ref)].slice(0, 500).sort((a, b) => (a.date < b.date ? -1 : 1))), actor]
        );
      }
    })
  );
  for (const id of ids) void emitEvent(dataId, { type: "owner.statement_finalised", entity: "prop_owner_statement", entityId: id, data: { property_id: propertyId, period_key: period } });
  return (await listStatements(dataId, { propertyId })).filter((s) => ids.includes(s.id));
}

interface Row {
  id: string; owner_id: string; owner_name: string; owner_email: string | null; property_id: string; property_name: string; period_key: string; currency: string; share_bp: number; collected_minor: string; fee_minor: string; costs_minor: string; net_minor: string;
  opening_minor: string; payable_minor: string; lines: string | null; status: string; created_at: Ts; p_amount: string | null; p_method: string | null; p_ref: string | null; p_on: string | null;
}
const SELECT = `SELECT s.id, s.owner_id, o.name AS owner_name, o.email AS owner_email, s.property_id, p.name AS property_name, s.period_key, s.currency, s.share_bp, s.collected_minor, s.fee_minor, s.costs_minor, s.net_minor, s.opening_minor, s.payable_minor, s.lines, s.status, s.created_at,
  y.amount_minor AS p_amount, y.method AS p_method, y.reference AS p_ref, y.paid_on::text AS p_on
  FROM prop_owner_statements s JOIN prop_owners o ON o.id = s.owner_id AND o.user_id = s.user_id JOIN prop_properties p ON p.id = s.property_id AND p.user_id = s.user_id LEFT JOIN prop_payouts y ON y.statement_id = s.id AND y.user_id = s.user_id`;

function toStatement(r: Row): OwnerStatementDTO {
  return {
    id: r.id, owner_id: r.owner_id, owner_name: r.owner_name, owner_email: r.owner_email, property_id: r.property_id, property_name: r.property_name, period_key: r.period_key, currency: r.currency, share_bp: Number(r.share_bp), collected_minor: Number(r.collected_minor),
    fee_minor: Number(r.fee_minor), costs_minor: Number(r.costs_minor), net_minor: Number(r.net_minor), opening_minor: Number(r.opening_minor), payable_minor: Number(r.payable_minor), lines: parseJson<StatementSourceLine[]>(r.lines, []),
    status: r.status === "paid" ? "paid" : r.status === "carried" ? "carried" : "final", payout: r.p_amount === null ? null : { amount_minor: Number(r.p_amount), method: r.p_method ?? "", reference: r.p_ref, paid_on: r.p_on ?? "" }, created_at: iso(r.created_at),
  };
}

export async function listStatements(dataId: string, opts: { propertyId?: string | null; ownerId?: string | null; limit?: number } = {}): Promise<OwnerStatementDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${SELECT} WHERE s.user_id = $1`;
  if (opts.propertyId) { params.push(opts.propertyId); sql += ` AND s.property_id = $${params.length}`; }
  if (opts.ownerId) { params.push(opts.ownerId); sql += ` AND s.owner_id = $${params.length}`; }
  params.push(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  return (await query<Row>(`${sql} ORDER BY s.period_key DESC, o.name ASC, s.id ASC LIMIT $${params.length}`, params)).map(toStatement);
}
export async function getStatement(dataId: string, id: string): Promise<OwnerStatementDTO | null> {
  const r = await queryOne<Row>(`${SELECT} WHERE s.user_id = $1 AND s.id = $2`, [dataId, id]);
  return r ? toStatement(r) : null;
}

/** Record that an owner was paid. One payout per statement; a statement carried forward cannot be paid. */
export async function recordPayout(dataId: string, statementId: string, input: { method: "bank" | "cash"; reference?: string | null; paid_on: string }, actor: string): Promise<OwnerStatementDTO> {
  const before = await getStatement(dataId, statementId);
  if (!before) throw notFound("Statement");
  if (before.payable_minor <= 0) throw new PropertyError("nothing_due", "Nothing is owed to the owner", 409);
  let ok = false;
  const payoutId = randomUUID();
  await withRetry(() =>
    transaction(async (c) => {
      const r = await c.query<{ payable_minor: string; currency: string; owner_id: string }>(`UPDATE prop_owner_statements SET status = 'paid', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'final' AND payable_minor > 0 RETURNING payable_minor, currency, owner_id`, [statementId, dataId]);
      ok = (r.rowCount ?? 0) > 0;
      if (!ok) return;
      await c.query(`INSERT INTO prop_payouts (id, user_id, statement_id, owner_id, amount_minor, currency, method, reference, paid_on, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [payoutId, dataId, statementId, r.rows[0].owner_id, r.rows[0].payable_minor, r.rows[0].currency, input.method, input.reference ?? null, input.paid_on, actor]);
    })
  );
  if (!ok) throw new PropertyError("conflict", before.status === "carried" ? "This balance was carried into a later statement" : "This statement is already paid", 409);
  void emitEvent(dataId, { type: "owner.paid", entity: "prop_payout", entityId: payoutId, data: { statement_id: statementId, owner_id: before.owner_id, amount_minor: before.payable_minor, currency: before.currency } });
  return (await getStatement(dataId, statementId)) ?? before;
}

const csvCell = (v: string | number): string => {
  let s = String(v);
  // A leading formula character would run in a spreadsheet.
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function statementCsv(s: OwnerStatementDTO): string {
  const money = (m: number) => minorToText(m, s.currency);
  const rows: Array<Array<string | number>> = [
    ["Owner", s.owner_name], ["Property", s.property_name], ["Month", s.period_key], ["Share %", (s.share_bp / 100).toFixed(2)], ["Currency", s.currency], [],
    ["Date", "Item", "Amount (whole property)"], ...s.lines.map((l) => [l.date, l.label, money(l.amount_minor)]), [],
    ["Collected (your share)", money(s.collected_minor)], ["Management fee", money(-s.fee_minor)], ["Repairs", money(-s.costs_minor)], ["Net", money(s.net_minor)], ["Brought forward", money(s.opening_minor)], ["Payable", money(s.payable_minor)],
  ];
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
