import { randomUUID } from "crypto";
import { isUndefinedColumn, query, queryOne } from "@/lib/dsql";
import { resolveShareToken, type ShareTokenRow } from "@/lib/share-tokens";
import { tableExists } from "@/lib/table-exists";
import { setTaskDone } from "@/lib/tasks/repeat";
import { minutesBetween } from "@/lib/finance/time";
import { openAttendance } from "@/lib/workforce/attendance";
import { clockPolicy, clockState, punch, type PunchInput } from "@/lib/timeclock/clock";
import { verifyClockPin } from "@/lib/timeclock/pins";
import { requestFix, type FixInput } from "@/lib/timeclock/fixes";
import { getClockSettings, setLocationConsent } from "@/lib/timeclock/settings";
import type { ClockPolicy, ClockState } from "@/lib/timeclock/pure";
import { requestLeave } from "@/lib/workforce/leave";
import { WorkforceError } from "@/lib/workforce/staff";
import { isValidYmd, LEAVE_KINDS, type LeaveKind } from "@/lib/workforce/pure";
import { rateLimitAsync } from "@/lib/request-limits";
import { JobError, getJobRow, setJobParts, setJobStatus, signJob, toJobDTO, updateChecklistItem, type JobRow } from "@/lib/scheduling/jobs";
import { formatAddress, parseAddress, parseChecklist, parseParts, parseStringArray, type ChecklistItem, type JobPart, type JobStatus } from "@/lib/scheduling/pure";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";

/** Crew clock-ins are ordinary time_entries rows keyed by ref_kind/ref_id = crew/<token id>. */
export const CREW_REF_KIND = "crew";

/**
 * Crew mode: what a field worker sees and can do through a `crew` share
 * token (no account). Everything is scoped to the token's workspace.
 */

export interface CrewTask {
  id: string;
  title: string;
  done: boolean;
  created_at: string;
}

/** Booking as shown to field crew. The customer's email is deliberately not included: crew only needs a name and a number to call. */
export interface CrewBooking {
  id: string;
  name: string;
  phone: string | null;
  starts_at: string;
  ends_at: string;
  status: string;
  notes: string | null;
}

/** A published shift as shown to the person it belongs to. */
export interface CrewShift {
  id: string;
  starts_at: string;
  ends_at: string;
  role_title: string | null;
  location: string | null;
  status: string;
}

/** A service job as shown to field crew (no customer email; name, phone and site only). */
export interface CrewJob {
  id: string;
  number: string;
  title: string;
  description: string | null;
  status: JobStatus;
  priority: string;
  scheduled_start: string | null;
  scheduled_end: string | null;
  route_order: number | null;
  address: string;
  lat: number | null;
  lng: number | null;
  customer: { name: string | null; phone: string | null } | null;
  checklist: ChecklistItem[];
  parts: JobPart[];
  signed: boolean;
}

export interface CrewProduct {
  id: string;
  name: string;
  sku: string | null;
}

export interface CrewDay {
  workspace: string;
  label: string;
  timezone: string;
  date: string; // YYYY-MM-DD in timezone
  tasks: CrewTask[];
  bookings: CrewBooking[];
  openTickets: number | null;
  timeTracking: boolean;
  clockedInAt: string | null;
  /** Set when the crew link is tied to a staff profile (Workforce → Staff → crew link). */
  staff: { id: string; name: string } | null;
  /** Own clock state and rules, when the link is tied to a staff profile. */
  clock: { state: ClockState; policy: ClockPolicy } | null;
  /** Next 14 days of published shifts for the linked staff member. */
  upcomingShifts: CrewShift[];
  /** Pending leave requests for the linked staff member. */
  pendingLeave: number;
  /** Today's service jobs: the linked person's own, or every job of the day for an unlinked crew link. */
  jobs: CrewJob[];
  /** Stocked products for the parts-used picker. */
  products: CrewProduct[];
}

const CREW_JOB_COLS =
  "id, user_id, number, contact_id, site_address, lat, lng, record_id, project_id, booking_id, quote_id, ticket_id, title, description, priority, status, scheduled_start, scheduled_end, assigned_staff_ids, resource_id, route_order, checklist, parts, labour_minutes, customer_signature, en_route_at, on_site_at, completed_at, cancelled_at, invoice_id, report_attachment_id, created_by, created_at, updated_at";

async function crewJobs(dataId: string, staffId: string | null, start: Date, end: Date): Promise<CrewJob[]> {
  const rows = await query<JobRow>(
    `SELECT ${CREW_JOB_COLS} FROM service_jobs WHERE user_id = $1 AND scheduled_start >= $2 AND scheduled_start < $3 AND status IN ('scheduled','en_route','on_site','completed')
      ORDER BY route_order ASC NULLS LAST, scheduled_start ASC LIMIT 100`,
    [dataId, start.toISOString(), end.toISOString()]
  ).catch(() => [] as JobRow[]);
  const mine = staffId ? rows.filter((r) => parseStringArray(r.assigned_staff_ids).includes(staffId)) : rows;
  const contactIds = [...new Set(mine.map((r) => r.contact_id).filter((v): v is string => Boolean(v)))];
  const contacts = contactIds.length
    ? await query<{ id: string; full_name: string | null; phone: string | null }>(`SELECT id, full_name, phone FROM crm_contacts WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, contactIds]).catch(() => [])
    : [];
  const byId = new Map(contacts.map((c) => [c.id, c]));
  return mine.map((r) => {
    const d = toJobDTO(r);
    const c = r.contact_id ? byId.get(r.contact_id) : undefined;
    return {
      id: d.id,
      number: d.number,
      title: d.title,
      description: d.description,
      status: d.status,
      priority: d.priority,
      scheduled_start: d.scheduled_start,
      scheduled_end: d.scheduled_end,
      route_order: d.route_order,
      address: formatAddress(parseAddress(r.site_address)),
      lat: d.lat,
      lng: d.lng,
      customer: c ? { name: c.full_name, phone: c.phone } : null,
      checklist: parseChecklist(r.checklist),
      parts: parseParts(r.parts),
      signed: Boolean(d.customer_signature),
    };
  });
}

/** The crew link may only touch today's-ish jobs it can see: the linked person's own, or any job of the workspace for an unlinked link. */
export async function crewJobFor(t: CrewToken, jobId: string): Promise<JobRow> {
  const job = await getJobRow(t.user_id, jobId).catch(() => null);
  if (!job) throw new CrewActionError(404, "Job not found.");
  if (t.staff_id && !parseStringArray(job.assigned_staff_ids).includes(t.staff_id)) throw new CrewActionError(403, "This job is not assigned to you.");
  return job;
}

export function isValidTimeZone(tz: string | null | undefined): tz is string {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Y-M-D of `now` in `tz`, plus the UTC instants of that local day's start/end. */
export function dayRangeInTz(tz: string, now = new Date()): { date: string; start: Date; end: Date } {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  // Offset = (wall clock interpreted as UTC) − actual instant.
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offsetMs = wall - Math.floor(now.getTime() / 1000) * 1000;
  const start = new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offsetMs);
  const end = new Date(start.getTime() + 86_400_000);
  return { date, start, end };
}

export type CrewToken = ShareTokenRow & { label: string | null; staff_id: string | null };

export async function resolveCrewToken(token: string): Promise<CrewToken | null> {
  const row = await resolveShareToken("crew", token);
  if (!row) return null;
  const extra = await queryOne<{ label: string | null; staff_id: string | null }>(`SELECT label, staff_id FROM share_tokens WHERE id = $1`, [row.id]).catch(
    async () => (await queryOne<{ label: string | null }>(`SELECT label FROM share_tokens WHERE id = $1`, [row.id]).catch(() => null)) as { label: string | null; staff_id?: string | null } | null
  );
  // A link made for one person stops with them: without this it would fall back to showing everyone's day.
  if (extra?.staff_id) {
    const person = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2 AND active = TRUE`, [row.user_id, extra.staff_id]);
    if (!person) return null;
  }
  return { ...row, label: extra?.label ?? null, staff_id: extra?.staff_id ?? null };
}

/**
 * The login of the person a crew link belongs to: tasks are given to a login, not to a staff profile. Null for someone
 * without a login, and when it cannot be read; they then see only what nobody is assigned to.
 */
async function crewLogin(dataId: string, staffId: string): Promise<string | null> {
  const row = await queryOne<{ user_id: string | null }>(`SELECT m.user_id FROM staff_profiles s JOIN memberships m ON m.id = s.membership_id WHERE s.user_id = $1 AND s.id = $2`, [dataId, staffId]).catch(() => null);
  return row?.user_id ?? null;
}

/**
 * Tasks or bookings a link may see and change: for one person's link their own and unassigned ones, for a shared link all.
 * `run` gets the extra condition and its value. Before the column exists nothing can be assigned to anyone, so every row
 * counts as unassigned.
 */
async function onlyTheirs<T>(column: "assignee_id" | "staff_id", linked: boolean, who: string | null, at: number, run: (and: string, value: unknown[]) => Promise<T[]>): Promise<T[]> {
  if (!linked) return run("", []);
  try {
    return await run(` AND (${column} IS NULL OR ${column} = $${at}::text)`, [who]);
  } catch (err) {
    if (!isUndefinedColumn(err)) throw err;
    return run("", []);
  }
}

async function defaultTimezone(dataId: string): Promise<string> {
  const cal = await queryOne<{ timezone: string }>(`SELECT timezone FROM calendars WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`, [dataId]).catch(() => null);
  return isValidTimeZone(cal?.timezone) ? cal.timezone : "UTC";
}

export async function getCrewDay(t: CrewToken, tzParam?: string | null): Promise<CrewDay> {
  const dataId = t.user_id;
  const timezone = isValidTimeZone(tzParam) ? tzParam : await defaultTimezone(dataId);
  const { date, start, end } = dayRangeInTz(timezone);

  const linked = Boolean(t.staff_id);
  const login = t.staff_id ? await crewLogin(dataId, t.staff_id) : null;
  const [org, tasks, bookings, hasTickets, hasTime] = await Promise.all([
    queryOne<{ name: string }>(`SELECT name FROM organizations WHERE id = $1`, [t.entity_id]).catch(() => null),
    onlyTheirs<CrewTask>("assignee_id", linked, login, 3, (and, value) =>
      query<CrewTask>(
        `SELECT id, title, done, created_at FROM tasks WHERE user_id = $1 AND deleted_at IS NULL AND (done = FALSE OR created_at >= $2)${and}
          ORDER BY done ASC, created_at DESC LIMIT 100`,
        [dataId, start.toISOString(), ...value]
      )
    ).catch(() => [] as CrewTask[]),
    onlyTheirs<CrewBooking>("staff_id", linked, t.staff_id, 4, (and, value) =>
      query<CrewBooking>(
        `SELECT id, name, phone, starts_at, ends_at, status, notes FROM bookings
          WHERE user_id = $1 AND starts_at >= $2 AND starts_at < $3 AND status <> 'cancelled'${and} ORDER BY starts_at ASC LIMIT 100`,
        [dataId, start.toISOString(), end.toISOString(), ...value]
      )
    ).catch(() => [] as CrewBooking[]),
    tableExists("tickets"),
    tableExists("time_entries"),
  ]);

  let openTickets: number | null = null;
  if (hasTickets) {
    const row = await queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM tickets WHERE user_id = $1 AND status IN ('open','pending')`, [dataId]).catch(() => null);
    openTickets = row ? Number(row.n) : null;
  }

  let clockedInAt: string | null = null;
  if (hasTime) {
    const open = await queryOne<{ started_at: string }>(
      `SELECT started_at FROM time_entries WHERE user_id = $1 AND ref_kind = $2 AND ref_id = $3 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1`,
      [dataId, CREW_REF_KIND, t.id]
    ).catch(() => null);
    clockedInAt = open?.started_at ? new Date(open.started_at).toISOString() : null;
  }

  // Workforce self-service: the person's own published shifts and leave, when the link is tied to a staff profile.
  let staff: CrewDay["staff"] = null;
  let upcomingShifts: CrewShift[] = [];
  let pendingLeave = 0;
  let clock: CrewDay["clock"] = null;
  if (t.staff_id) {
    const [profile, shifts, leave, openAtt] = await Promise.all([
      queryOne<{ id: string; display_name: string }>(`SELECT id, display_name FROM staff_profiles WHERE user_id = $1 AND id = $2 AND active = TRUE`, [dataId, t.staff_id]).catch(() => null),
      query<CrewShift>(
        `SELECT id, starts_at, ends_at, role_title, location, status FROM shifts WHERE user_id = $1 AND staff_id = $2 AND status IN ('published','confirmed','swapped') AND ends_at >= $3 AND starts_at < $4 ORDER BY starts_at ASC LIMIT 50`,
        [dataId, t.staff_id, start.toISOString(), new Date(start.getTime() + 14 * 86_400_000).toISOString()]
      ).catch(() => [] as CrewShift[]),
      queryOne<{ n: string }>(`SELECT COUNT(*)::text AS n FROM leave_requests WHERE user_id = $1 AND staff_id = $2 AND status = 'pending'`, [dataId, t.staff_id]).catch(() => null),
      openAttendance(dataId, t.staff_id).catch(() => null),
    ]);
    if (profile) {
      staff = { id: profile.id, name: profile.display_name };
      upcomingShifts = shifts.map((s) => ({ ...s, starts_at: new Date(s.starts_at).toISOString(), ends_at: new Date(s.ends_at).toISOString() }));
      pendingLeave = Number(leave?.n ?? 0);
      if (!clockedInAt && openAtt) clockedInAt = openAtt.clock_in;
      const [state, policy] = await Promise.all([clockState(dataId, profile.id).catch(() => null), clockPolicy(dataId, profile.id, "crew").catch(() => null)]);
      if (state && policy) clock = { state, policy };
    }
  }

  const [jobs, products] = await Promise.all([
    crewJobs(dataId, staff?.id ?? t.staff_id, start, end),
    query<CrewProduct>(`SELECT id, name, sku FROM products WHERE user_id = $1 AND deleted_at IS NULL AND active = TRUE AND kind <> 'service' AND options IS NULL ORDER BY name ASC LIMIT 200`, [dataId]).catch(() => [] as CrewProduct[]),
  ]);

  return {
    jobs,
    products,
    workspace: org?.name ?? "Workspace",
    label: t.label ?? "Crew",
    timezone,
    date,
    tasks: tasks.map((r) => ({ ...r, created_at: new Date(r.created_at).toISOString() })),
    bookings: bookings.map((b) => ({ ...b, starts_at: new Date(b.starts_at).toISOString(), ends_at: new Date(b.ends_at).toISOString() })),
    openTickets,
    timeTracking: hasTime || Boolean(staff),
    clockedInAt,
    staff,
    clock,
    upcomingShifts,
    pendingLeave,
  };
}

export type CrewAction =
  | { action: "complete_task"; taskId: string; done?: boolean }
  | { action: "add_note"; note: string; bookingId?: string | null }
  | ({ action: "clock_in" | "clock_out" | "break_start" | "break_end" } & Pick<PunchInput, "pin" | "location" | "location_consent">)
  | { action: "request_fix"; pin?: string | null; fix: FixInput }
  | { action: "withdraw_location_consent" }
  | { action: "request_leave"; kind: LeaveKind; starts_on: string; ends_on: string; note?: string | null }
  | { action: "job_status"; jobId: string; status: "en_route" | "on_site" | "completed"; note?: string | null }
  | { action: "job_checklist"; jobId: string; itemId: string; done?: boolean; notes?: string | null }
  | { action: "job_parts"; jobId: string; parts: Array<{ product_id: string; qty: number }> }
  | { action: "job_signature"; jobId: string; name: string; svg_path?: string | null; typed_confirm?: boolean; ip?: string | null };

export class CrewActionError extends Error {
  /** Stable code for translated screens, when the rule has one. */
  readonly code?: string;
  constructor(public readonly status: number, message: string, code?: string) {
    super(message);
    this.code = code;
    this.name = "CrewActionError";
  }
}

export const CREW_LEAVE_MAX_DAYS = 365;
export const CREW_LEAVE_REQUESTS_PER_DAY = 10;

/** Crew links may only file real, bounded date ranges (≤ 365 days, within the next two years). */
export function assertCrewLeaveRange(startsOn: string, endsOn: string, now = new Date()): void {
  if (!isValidYmd(startsOn) || !isValidYmd(endsOn)) throw new CrewActionError(400, "Leave dates must be real calendar dates (YYYY-MM-DD).");
  const start = Date.parse(`${startsOn}T00:00:00Z`);
  const end = Date.parse(`${endsOn}T00:00:00Z`);
  if (end < start) throw new CrewActionError(400, "Leave must end on or after it starts.");
  if ((end - start) / 86_400_000 >= CREW_LEAVE_MAX_DAYS) throw new CrewActionError(400, `Leave requests are limited to ${CREW_LEAVE_MAX_DAYS} days.`);
  const horizon = now.getTime() + 2 * 366 * 86_400_000;
  if (start > horizon) throw new CrewActionError(400, "Leave cannot start more than two years ahead.");
  if (end < now.getTime() - 366 * 86_400_000) throw new CrewActionError(400, "Leave cannot end more than a year in the past.");
}

/**
 * Crew timer in `time_entries` (billing / job-costing trail). Clock-in is a
 * conditional INSERT (one open timer per token, decided inside the statement);
 * clock-out closes the open timer and fills `minutes`. Returns null when there
 * was nothing to do (already open / nothing open). Throws on DB errors.
 */
async function crewTimeEntry(dataId: string, t: CrewToken, who: string, action: "clock_in" | "clock_out"): Promise<Record<string, unknown> | null> {
  if (action === "clock_in") {
    const id = randomUUID();
    const startedAt = new Date().toISOString();
    const currency = await getWorkspaceCurrency(dataId);
    const inserted = await query<{ id: string }>(
      `INSERT INTO time_entries (id, user_id, member_id, ref_kind, ref_id, description, started_at, rate_minor, currency, billable)
       SELECT $1, $2, NULL, $3, $4, $5, $6, 0, $7, FALSE
        WHERE NOT EXISTS (SELECT 1 FROM time_entries WHERE user_id = $2 AND ref_kind = $3 AND ref_id = $4 AND ended_at IS NULL)
       RETURNING id`,
      [id, dataId, CREW_REF_KIND, t.id, `Crew: ${who}`, startedAt, currency]
    );
    if (inserted.length === 0) return null;
    if (t.staff_id) await query(`UPDATE time_entries SET staff_id = $3 WHERE id = $1 AND user_id = $2`, [id, dataId, t.staff_id]).catch(() => undefined);
    return { entryId: id, startedAt };
  }
  const rows = await query<{ id: string; started_at: string | Date; ended_at: string | Date }>(
    `UPDATE time_entries SET ended_at = NOW() WHERE user_id = $1 AND ref_kind = $2 AND ref_id = $3 AND ended_at IS NULL RETURNING id, started_at, ended_at`,
    [dataId, CREW_REF_KIND, t.id]
  );
  if (!rows[0]) return null;
  const startedAt = new Date(rows[0].started_at).toISOString();
  const endedAt = new Date(rows[0].ended_at).toISOString();
  // Fill `minutes` so the entry shows up in billables / job costing like any other stopped timer.
  await query(`UPDATE time_entries SET minutes = $3 WHERE id = $1 AND user_id = $2`, [rows[0].id, dataId, minutesBetween(startedAt, endedAt)]).catch(() => undefined);
  return { entryId: rows[0].id, startedAt, endedAt };
}

/** Clock rules (PIN, location, state) → crew errors with a code. */
function crewClockError(err: unknown): never {
  if (err instanceof WorkforceError) {
    const own = err.details && typeof err.details === "object" ? (err.details as { code?: unknown }).code : undefined;
    const code = typeof own === "string" ? own : err.name === "ClockPinError" ? (err.status === 429 ? "rate_limited" : "wrong_pin") : undefined;
    throw new CrewActionError(err.status, err.message, code);
  }
  throw err;
}

function crewJobError(err: unknown): never {
  if (err instanceof JobError) throw new CrewActionError(err.status, err.message);
  throw err;
}

export async function runCrewAction(t: CrewToken, a: CrewAction): Promise<Record<string, unknown>> {
  const dataId = t.user_id;
  const who = t.label ?? "Crew";
  const actor = `crew:${t.id}`;
  switch (a.action) {
    case "job_status": {
      const job = await crewJobFor(t, a.jobId);
      // Offline queues may replay a tap: an already-applied status is a no-op, not an error.
      if (job.status === a.status) return { job: toJobDTO(job), replayed: true };
      try {
        // Crew completion never raises the invoice: the office reviews and bills from the dispatch board.
        const r = await setJobStatus(dataId, job.id, a.status, { note: a.note ?? null, actor, skipInvoice: true });
        return { job: r.job, warnings: r.completion?.warnings ?? [] };
      } catch (err) {
        return crewJobError(err);
      }
    }
    case "job_checklist": {
      await crewJobFor(t, a.jobId);
      try {
        return { job: await updateChecklistItem(dataId, a.jobId, { item_id: a.itemId, done: a.done, notes: a.notes }, actor) };
      } catch (err) {
        return crewJobError(err);
      }
    }
    case "job_parts": {
      await crewJobFor(t, a.jobId);
      try {
        return { job: await setJobParts(dataId, a.jobId, a.parts, actor) };
      } catch (err) {
        return crewJobError(err);
      }
    }
    case "job_signature": {
      await crewJobFor(t, a.jobId);
      try {
        return { job: await signJob(dataId, a.jobId, { name: a.name, svg_path: a.svg_path ?? null, typed_confirm: a.typed_confirm }, a.ip ?? null, actor) };
      } catch (err) {
        return crewJobError(err);
      }
    }
    case "complete_task": {
      const login = t.staff_id ? await crewLogin(dataId, t.staff_id) : null;
      const rows = await onlyTheirs<{ id: string; done: boolean }>("assignee_id", Boolean(t.staff_id), login, 4, (and, value) =>
        setTaskDone(dataId, a.taskId, a.done ?? true, { and, value }).then((r) => (r ? [{ id: r.task.id, done: r.task.done }] : []))
      );
      if (!rows[0]) throw new CrewActionError(404, "Task not found.");
      return { task: rows[0] };
    }
    case "add_note": {
      const note = a.note.trim().slice(0, 2000);
      if (!note) throw new CrewActionError(400, "Note is empty.");
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      if (a.bookingId) {
        const line = `[${stamp} ${who}] ${note}`;
        const rows = await onlyTheirs<{ id: string }>("staff_id", Boolean(t.staff_id), t.staff_id, 4, (and, value) =>
          query<{ id: string }>(
            `UPDATE bookings SET notes = CONCAT(COALESCE(notes, ''), CASE WHEN notes IS NULL OR notes = '' THEN '' ELSE E'\n' END, $3::text), updated_at = NOW()
              WHERE id = $1 AND user_id = $2${and} RETURNING id`,
            [a.bookingId, dataId, line, ...value]
          )
        );
        if (!rows[0]) throw new CrewActionError(404, "Booking not found.");
      }
      // Surface it to the workspace owner in the notification bell.
      await query(`INSERT INTO notifications (user_id, title, body) VALUES ($1, $2, $3)`, [dataId, `Crew note from ${who}`, note]).catch((err) =>
        console.warn("[crew] could not notify owner:", err instanceof Error ? err.message : err)
      );
      return { ok: true };
    }
    case "request_leave": {
      if (!t.staff_id) throw new CrewActionError(403, "This link is not tied to a staff profile.");
      if (!LEAVE_KINDS.includes(a.kind)) throw new CrewActionError(400, "Unknown leave kind.");
      assertCrewLeaveRange(a.starts_on, a.ends_on);
      if (!(await rateLimitAsync(`crew:leave:${t.id}`, CREW_LEAVE_REQUESTS_PER_DAY, 86_400_000)).allowed) throw new CrewActionError(429, "Too many leave requests from this link today.");
      try {
        const leave = await requestLeave(dataId, { staff_id: t.staff_id, kind: a.kind, starts_on: a.starts_on, ends_on: a.ends_on, note: a.note ?? null }, `crew:${t.id}`);
        return { leave };
      } catch (err) {
        if (err instanceof WorkforceError) throw new CrewActionError(err.status, err.message);
        throw err;
      }
    }
    case "break_start":
    case "break_end":
    case "request_fix":
    case "withdraw_location_consent": {
      if (!t.staff_id) throw new CrewActionError(403, "This link is not tied to a staff profile.");
      try {
        if (a.action === "withdraw_location_consent") {
          await setLocationConsent(dataId, t.staff_id, (await getClockSettings(dataId)).location_notice, false);
          return { ok: true };
        }
        if (a.action === "request_fix") {
          if ((await clockPolicy(dataId, t.staff_id, "crew")).pin_required) await verifyClockPin(dataId, t.staff_id, a.pin);
          return { fix: await requestFix(dataId, t.staff_id, a.fix, { source: "crew", actor }) };
        }
        return { state: await punch(dataId, t.staff_id, a.action, "crew", { pin: a.pin }) };
      } catch (err) {
        return crewClockError(err);
      }
    }
    case "clock_in":
    case "clock_out": {
      const hasTime = await tableExists("time_entries");
      if (!hasTime && !t.staff_id) throw new CrewActionError(501, "Time tracking is not enabled for this workspace.");
      // Attendance (workforce) when the link is tied to a staff profile; time_entries keeps the billing/job-costing trail.
      if (t.staff_id) {
        // Attendance is authoritative for staff-linked links: "already clocked in" / "not clocked in"
        // is decided here, and the time_entries mirror below is best-effort so the two trails never
        // disagree about whether this person is on the clock (payroll reads attendance.minutes).
        let state: ClockState;
        const before = a.action === "clock_out" ? await openAttendance(dataId, t.staff_id) : null;
        try {
          state = await punch(dataId, t.staff_id, a.action, "crew", { pin: a.pin, location: a.location ?? null, location_consent: a.location_consent });
        } catch (err) {
          return crewClockError(err);
        }
        const last = state.recent.find((r) => r.id === (before?.id ?? state.attendance_id)) ?? null;
        const base = a.action === "clock_in" ? { attendanceId: state.attendance_id, startedAt: state.clocked_in_at, state } : { attendanceId: before?.id ?? null, startedAt: before?.clock_in ?? null, endedAt: last?.clock_out ?? null, state };
        if (!hasTime) return base;
        try {
          const mirrored = await crewTimeEntry(dataId, t, who, a.action);
          return { ...base, ...(mirrored ?? {}) };
        } catch (err) {
          console.warn("[crew] time_entries mirror failed:", err instanceof Error ? err.message : err);
          return base;
        }
      }
      try {
        const entry = await crewTimeEntry(dataId, t, who, a.action);
        if (!entry) throw new CrewActionError(409, a.action === "clock_in" ? "Already clocked in." : "Not clocked in.");
        return entry;
      } catch (err) {
        if (err instanceof CrewActionError) throw err;
        console.warn("[crew] time_entries write failed:", err instanceof Error ? err.message : err);
        throw new CrewActionError(501, "Time tracking is not available right now.");
      }
    }
    default:
      throw new CrewActionError(400, "Unsupported action.");
  }
}
