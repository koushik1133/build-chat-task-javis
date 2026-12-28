import { z } from "zod";
import { Id, ListQuery } from "./schemas";

/** API v1 schemas for the time clock, pay runs and bank feeds (Phase 14). Money is minor units of the stated currency. */

const Ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const AttendanceListQuery = ListQuery.extend({ staff_id: Id.optional(), from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional() });
export const Attendance = z.object({
  id: Id,
  staff_id: z.string(),
  staff_name: z.string().nullable(),
  shift_id: z.string().nullable(),
  clock_in: z.string(),
  clock_out: z.string().nullable(),
  source: z.enum(["crew", "manual", "shift", "kiosk", "self", "fix"]),
  minutes: z.number().int().nullable(),
  scheduled_minutes: z.number().int().nullable(),
  variance_minutes: z.number().int().nullable(),
  created_at: z.string(),
});

export const FixListQuery = ListQuery.extend({ status: z.enum(["pending", "approved", "rejected"]).optional(), staff_id: Id.optional() });
export const AttendanceFix = z.object({
  id: Id,
  staff_id: z.string(),
  staff_name: z.string().nullable(),
  attendance_id: z.string().nullable(),
  clock_in: z.string().nullable(),
  clock_out: z.string().nullable(),
  break_minutes: z.number().int().nullable(),
  reason: z.string(),
  status: z.enum(["pending", "approved", "rejected"]),
  source: z.string(),
  decided_by: z.string().nullable(),
  decided_at: z.string().nullable(),
  decision_note: z.string().nullable(),
  created_at: z.string(),
  current: z.object({ clock_in: z.string(), clock_out: z.string().nullable() }).nullable(),
});

export const PayRunListQuery = ListQuery.extend({ status: z.enum(["draft", "approved"]).optional() });
export const PayRun = z.object({
  id: Id,
  number: z.number().int(),
  period_from: Ymd,
  period_to: Ymd,
  pay_date: z.string().nullable(),
  timezone: z.string(),
  status: z.enum(["draft", "approved"]),
  totals: z.record(z.string(), z.number().int()).describe("Gross pay per currency, minor units"),
  note: z.string().nullable(),
  created_by: z.string().nullable(),
  approved_by: z.string().nullable(),
  approved_at: z.string().nullable(),
  created_at: z.string(),
  line_count: z.number().int().optional(),
});
export const PayRunDetail = z.object({
  run: PayRun,
  lines: z.array(
    z.object({
      id: Id,
      staff_id: z.string(),
      display_name: z.string(),
      role_title: z.string().nullable(),
      employment_type: z.string().nullable(),
      currency: z.string(),
      hourly_rate_minor: z.number().int(),
      regular_hours: z.number(),
      overtime_hours: z.number(),
      paid_leave_hours: z.number(),
      unpaid_leave_hours: z.number(),
      gross_minor: z.number().int(),
      reimbursement_minor: z.number().int(),
    })
  ),
});

export const BankFeed = z.object({
  id: Id,
  provider: z.string(),
  simulated: z.boolean(),
  institution_name: z.string(),
  status: z.enum(["active", "reauth", "disconnected"]),
  last_error: z.string().nullable(),
  created_at: z.string(),
  accounts: z.array(
    z.object({
      id: Id,
      link_id: z.string(),
      name: z.string(),
      mask: z.string().nullable(),
      currency: z.string(),
      account_id: z.string().nullable(),
      account_name: z.string().nullable(),
      auto_match: z.boolean(),
      status: z.enum(["unmapped", "active", "paused", "disconnected"]),
      start_date: z.string().nullable(),
      last_synced_at: z.string().nullable(),
      last_error: z.string().nullable(),
    })
  ),
});
