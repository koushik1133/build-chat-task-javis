import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { enqueueNotification } from "@/lib/notifications/outbox";
import { formatMoney } from "@/lib/money/items";
import { keysetClause, keysetOrder, type Cursor } from "@/lib/public-api/pagination";
import { cashVariance } from "./cart";
import { hasManagerPin, PinError, requireManager, resolveStaffToken } from "./pins";
import { getRegister, PosError, posAvailable } from "./registers";
import { buildSessionReport, sessionDrawer, type SessionReport, type SessionRowLite } from "./reports";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";

/**
 * Cash sessions (shifts on a till). One open session per register: the
 * insert is conditional and backed by the unique (user_id, register_id,
 * open_key) index, where open_key is the literal 'open' until the session
 * closes and its own id afterwards.
 */

interface SessionRow extends SessionRowLite {
  open_key: string;
  z_report: string | null;
}

export interface SessionDTO {
  id: string;
  register_id: string;
  status: "open" | "closed";
  opened_by: string | null;
  opened_at: string;
  opening_float_minor: number;
  closed_by: string | null;
  closed_at: string | null;
  counted_cash_minor: number | null;
  expected_cash_minor: number | null;
  variance_minor: number | null;
  notes: string | null;
}

const COLS = "id, user_id, register_id, open_key, opened_by, opened_at, opening_float_minor, closed_by, closed_at, counted_cash_minor, expected_cash_minor, variance_minor, status, notes, z_report";
const num = (v: string | number | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));
const iso = (v: string | Date | null | undefined): string | null => (v ? new Date(v).toISOString() : null);

export function toSessionDTO(r: SessionRowLite): SessionDTO {
  return {
    id: r.id,
    register_id: r.register_id,
    status: r.status === "closed" ? "closed" : "open",
    opened_by: r.opened_by,
    opened_at: iso(r.opened_at) ?? "",
    opening_float_minor: Number(r.opening_float_minor),
    closed_by: r.closed_by,
    closed_at: iso(r.closed_at),
    counted_cash_minor: num(r.counted_cash_minor),
    expected_cash_minor: num(r.expected_cash_minor),
    variance_minor: num(r.variance_minor),
    notes: r.notes,
  };
}

export const OpenSessionSchema = z.object({ register_id: z.string().min(1).max(100), opening_float_minor: z.number().int().min(0).max(1_000_000_000_000).default(0), notes: z.string().trim().max(1000).optional() }).strict();
export const CloseSessionSchema = z
  .object({
    counted_cash_minor: z.number().int().min(0).max(1_000_000_000_000),
    notes: z.string().trim().max(1000).optional(),
    /** Count-by-denomination sheet, kept with the Z report: { "2000": 3 }. */
    denominations: z.record(z.string().regex(/^\d{1,9}$/), z.number().int().min(0).max(1_000_000)).optional(),
  })
  .strict();
export const CASH_MOVEMENT_KINDS = ["pay_in", "pay_out", "drop"] as const;
export type CashMovementKind = (typeof CASH_MOVEMENT_KINDS)[number];
export const CashMovementSchema = z
  .object({
    kind: z.enum(CASH_MOVEMENT_KINDS),
    amount_minor: z.number().int().positive().max(1_000_000_000_000),
    reason: z.string().trim().max(300).optional(),
    /** PIN-signed-in cashier, and the manager who approves a pay-out over the register's threshold. */
    staff_token: z.string().max(300).optional(),
    approval: z.object({ staff_id: z.string().min(1).max(100), pin: z.string().min(4).max(6) }).strict().optional(),
  })
  .strict();

async function row(dataId: string, id: string): Promise<SessionRow | null> {
  return queryOne<SessionRow>(`SELECT ${COLS} FROM pos_sessions WHERE id = $1 AND user_id = $2`, [id, dataId]);
}

export async function getSession(dataId: string, id: string): Promise<SessionDTO | null> {
  const r = await row(dataId, id);
  return r ? toSessionDTO(r) : null;
}

export async function getSessionRow(dataId: string, id: string): Promise<SessionRowLite | null> {
  return row(dataId, id);
}

/** The open session on a register, if any. */
export async function currentSession(dataId: string, registerId: string): Promise<SessionDTO | null> {
  const r = await queryOne<SessionRow>(`SELECT ${COLS} FROM pos_sessions WHERE user_id = $1 AND register_id = $2 AND open_key = 'open'`, [dataId, registerId]);
  return r ? toSessionDTO(r) : null;
}

export async function listSessions(dataId: string, opts: { registerId?: string | null; status?: "open" | "closed" | null; limit?: number; cursor?: Cursor | null } = {}): Promise<SessionDTO[]> {
  if (!(await posAvailable())) return [];
  const params: unknown[] = [dataId];
  let sql = `SELECT ${COLS} FROM pos_sessions WHERE user_id = $1`;
  if (opts.registerId) {
    params.push(opts.registerId);
    sql += ` AND register_id = $${params.length}`;
  }
  if (opts.status) {
    params.push(opts.status);
    sql += ` AND status = $${params.length}`;
  }
  sql += keysetClause(opts.cursor, params, { col: "opened_at" });
  params.push(Math.min(Math.max(opts.limit ?? 50, 1), 200));
  sql += ` ORDER BY ${keysetOrder("", "opened_at")} LIMIT $${params.length}`;
  return (await query<SessionRow>(sql, params)).map(toSessionDTO);
}

/** Open a session with a float. 409 when the register already has one open. */
export async function openSession(dataId: string, input: z.infer<typeof OpenSessionSchema>, actorId: string | null): Promise<SessionDTO> {
  const register = await getRegister(dataId, input.register_id);
  if (!register) throw new PosError(404, "not_found", "Register not found");
  if (!register.active) throw new PosError(400, "register_archived", "This register is archived");
  const id = randomUUID();
  let inserted: Array<{ id: string }> = [];
  try {
    inserted = await withRetry(() =>
      query<{ id: string }>(
        `INSERT INTO pos_sessions (id, user_id, register_id, open_key, opened_by, opening_float_minor, status, notes)
         SELECT $1, $2, $3, 'open', $4, $5, 'open', $6
          WHERE NOT EXISTS (SELECT 1 FROM pos_sessions WHERE user_id = $2 AND register_id = $3 AND open_key = 'open')
         ON CONFLICT (user_id, register_id, open_key) DO NOTHING
         RETURNING id`,
        [id, dataId, register.id, actorId, input.opening_float_minor, input.notes ?? null]
      )
    );
  } catch (err) {
    if ((err as { code?: string }).code !== "23505") throw err;
  }
  if (inserted.length === 0) {
    const open = await currentSession(dataId, register.id);
    throw new PosError(409, "session_open", "This register already has an open session", open ? { session_id: open.id } : {});
  }
  const s = await getSession(dataId, id);
  if (!s) throw new Error("Session vanished after insert");
  return s;
}

export interface CashMovementDTO {
  id: string;
  session_id: string;
  kind: CashMovementKind;
  amount_minor: number;
  reason: string | null;
  created_by: string | null;
  created_at: string;
}

export async function listCashMovements(dataId: string, sessionId: string): Promise<CashMovementDTO[]> {
  const rows = await query<{ id: string; session_id: string; kind: CashMovementKind; amount_minor: string | number; reason: string | null; created_by: string | null; created_at: string | Date }>(
    `SELECT id, session_id, kind, amount_minor, reason, created_by, created_at FROM pos_cash_movements WHERE user_id = $1 AND session_id = $2 ORDER BY created_at ASC LIMIT 1000`,
    [dataId, sessionId]
  );
  return rows.map((m) => ({ ...m, amount_minor: Number(m.amount_minor), created_at: iso(m.created_at) ?? "" }));
}

/**
 * Who approved a cash movement. Pay-outs hand drawer cash to someone, so once the session's
 * pay-outs pass the register's void/refund threshold (0 = always) they need a manager, exactly
 * like a cash refund. Pay-ins and safe drops stay with the business and need none.
 *
 * Once a workspace has a manager PIN the manager has to type it (or be the PIN-signed-in cashier): a till left signed
 * in as the owner must not let whoever stands at it take cash out. Without any manager PIN the member's role decides.
 */
export async function authorizeCashMovement(dataId: string, sessionId: string, input: z.infer<typeof CashMovementSchema>, actor: { userId: string | null; role?: string | null }): Promise<string | null> {
  if (input.kind !== "pay_out") return null;
  const s = await row(dataId, sessionId);
  if (!s) throw new PosError(404, "not_found", "Session not found");
  const register = await getRegister(dataId, s.register_id);
  const prior = await queryOne<{ total: string | number | null }>(`SELECT SUM(amount_minor) AS total FROM pos_cash_movements WHERE user_id = $1 AND session_id = $2 AND kind = 'pay_out'`, [dataId, sessionId]);
  if (Number(prior?.total ?? 0) + input.amount_minor <= (register?.settings.void_approval_minor ?? 0)) return null;
  const staff = input.staff_token ? await resolveStaffToken(dataId, input.staff_token) : null;
  if (input.staff_token && !staff) throw new PosError(401, "staff_token_invalid", "Cashier sign-in has expired. Enter your PIN again.");
  try {
    const by = await requireManager(dataId, { userId: actor.userId, role: actor.role, staff }, input.approval);
    if (by.kind === "role" && (await hasManagerPin(dataId))) throw new PosError(403, "approval_required", "A manager needs to enter their PIN for this pay-out", { reasons: ["manager_pin_required"] });
    return by.by;
  } catch (err) {
    if (err instanceof PinError && err.code === "not_manager") throw new PosError(403, "approval_required", "A manager needs to approve this pay-out", { reasons: ["pay_out_over_threshold"] });
    throw err;
  }
}

/** Record a pay-in, pay-out or safe drop. Only while the session is open (checked in the same statement). */
export async function addCashMovement(dataId: string, sessionId: string, input: z.infer<typeof CashMovementSchema>, actorId: string | null): Promise<CashMovementDTO> {
  const id = randomUUID();
  const rows = await withRetry(() =>
    query<{ id: string }>(
      `INSERT INTO pos_cash_movements (id, user_id, session_id, kind, amount_minor, reason, created_by)
       SELECT $1, $2, $3, $4, $5, $6, $7 WHERE EXISTS (SELECT 1 FROM pos_sessions WHERE id = $3 AND user_id = $2 AND status = 'open')
       RETURNING id`,
      [id, dataId, sessionId, input.kind, input.amount_minor, input.reason ?? null, actorId]
    )
  );
  if (rows.length === 0) {
    const s = await getSession(dataId, sessionId);
    if (!s) throw new PosError(404, "not_found", "Session not found");
    throw new PosError(409, "session_closed", "This session is closed");
  }
  const all = await listCashMovements(dataId, sessionId);
  const m = all.find((x) => x.id === id);
  if (!m) throw new Error("Cash movement vanished after insert");
  return m;
}

export async function xReport(dataId: string, sessionId: string): Promise<SessionReport> {
  const s = await row(dataId, sessionId);
  if (!s) throw new PosError(404, "not_found", "Session not found");
  return buildSessionReport(dataId, s, "x");
}

/** Z report: the snapshot stored at close (so it never changes), or a 409 while the session is still open. */
export async function zReport(dataId: string, sessionId: string): Promise<SessionReport> {
  const s = await row(dataId, sessionId);
  if (!s) throw new PosError(404, "not_found", "Session not found");
  if (s.status !== "closed") throw new PosError(409, "session_open", "Close the session to produce its Z report");
  if (s.z_report) {
    try {
      return JSON.parse(s.z_report) as SessionReport;
    } catch {
      /* fall through and rebuild */
    }
  }
  return buildSessionReport(dataId, s, "z");
}

export interface CloseResult {
  session: SessionDTO;
  report: SessionReport;
  alert: boolean;
}

/**
 * Close a session with the counted cash. Expected cash is float + cash sales
 * − cash refunds + pay-ins − pay-outs − drops; the variance is counted −
 * expected. The claim is a conditional UPDATE, so two devices closing at once
 * produce exactly one close (the loser gets a 409).
 */
export async function closeSession(dataId: string, sessionId: string, input: z.infer<typeof CloseSessionSchema>, actorId: string | null): Promise<CloseResult> {
  const cur = await row(dataId, sessionId);
  if (!cur) throw new PosError(404, "not_found", "Session not found");
  if (cur.status !== "open") throw new PosError(409, "session_closed", "This session is already closed");
  // A sale whose request died must not keep the till open forever.
  const stuck = await query<{ id: string }>(`SELECT id FROM pos_sales WHERE user_id = $1 AND session_id = $2 AND status = 'processing' AND updated_at < NOW() - INTERVAL '10 minutes' LIMIT 50`, [dataId, sessionId]);
  if (stuck.length > 0) {
    const { recoverStaleSale } = await import("./sales");
    for (const s of stuck) await recoverStaleSale(dataId, s.id);
  }
  const pending = await queryOne<{ cnt: string | number }>(`SELECT COUNT(*) AS cnt FROM pos_sales WHERE user_id = $1 AND session_id = $2 AND status = 'processing'`, [dataId, sessionId]);
  if (Number(pending?.cnt ?? 0) > 0) throw new PosError(409, "sale_in_progress", "A sale is still being completed on this register. Try again in a moment.");
  const drawer = await sessionDrawer(dataId, cur);
  let variance = cashVariance(input.counted_cash_minor, drawer.expected_cash_minor);
  const claimed = await withRetry(() =>
    query<{ id: string }>(
      `UPDATE pos_sessions SET status = 'closed', open_key = id, closed_by = $3, closed_at = NOW(), counted_cash_minor = $4, expected_cash_minor = $5, variance_minor = $6, notes = COALESCE($7, notes)
        WHERE id = $1 AND user_id = $2 AND status = 'open' RETURNING id`,
      [sessionId, dataId, actorId, input.counted_cash_minor, drawer.expected_cash_minor, variance, input.notes ?? null]
    )
  );
  if (claimed.length === 0) throw new PosError(409, "session_closed", "This session is already closed");
  let closed = await row(dataId, sessionId);
  if (!closed) throw new Error("Session vanished after close");
  // A pay-out recorded while the drawer was being counted belongs in the expected cash: recompute now nothing can be added.
  const settled = await sessionDrawer(dataId, closed);
  if (settled.expected_cash_minor !== drawer.expected_cash_minor) {
    drawer.expected_cash_minor = settled.expected_cash_minor;
    variance = cashVariance(input.counted_cash_minor, settled.expected_cash_minor);
    await query(`UPDATE pos_sessions SET expected_cash_minor = $3, variance_minor = $4 WHERE id = $1 AND user_id = $2`, [sessionId, dataId, settled.expected_cash_minor, variance]);
    closed = (await row(dataId, sessionId)) ?? closed;
  }
  const report = await buildSessionReport(dataId, closed, "z");
  const snapshot = input.denominations ? { ...report, denominations: input.denominations } : report;
  await query(`UPDATE pos_sessions SET z_report = $3 WHERE id = $1 AND user_id = $2`, [sessionId, dataId, JSON.stringify(snapshot)]).catch((err) => console.error("[pos] z report snapshot failed:", err));

  const register = await getRegister(dataId, closed.register_id);
  const threshold = register?.settings.variance_alert_minor ?? 0;
  const currency = register?.currency ?? (await getWorkspaceCurrency(dataId));
  void emitEvent(dataId, {
    type: "pos.session_closed",
    entity: "pos_session",
    entityId: sessionId,
    data: { register_id: closed.register_id, register: register?.name ?? null, expected_cash_minor: drawer.expected_cash_minor, counted_cash_minor: input.counted_cash_minor, variance_minor: variance, sales: report.sales.count, gross_minor: report.sales.gross_minor, currency },
  });
  const alert = Math.abs(variance) > threshold;
  if (alert) {
    void emitEvent(dataId, { type: "pos.cash_variance", entity: "pos_session", entityId: sessionId, data: { register_id: closed.register_id, register: register?.name ?? null, variance_minor: variance, threshold_minor: threshold, currency } });
    await enqueueNotification(dataId, {
      channel: "in_app",
      recipient: dataId,
      subject: `Cash ${variance < 0 ? "short" : "over"} on ${register?.name ?? "register"}`,
      body: `The drawer was ${formatMoney(Math.abs(variance), currency)} ${variance < 0 ? "short" : "over"} at close (expected ${formatMoney(drawer.expected_cash_minor, currency)}, counted ${formatMoney(input.counted_cash_minor, currency)}).`,
      data: { kind: "pos_cash_variance", category: "billing", session_id: sessionId, url: "/pos/reports" },
    }).catch((err) => console.error("[pos] variance notification failed:", err));
  }
  return { session: toSessionDTO(closed), report, alert };
}
