import { describe, expect, it } from "vitest";
import { CalendarDate } from "@/lib/validation/calendar-date";
import { isValidYmd } from "@/lib/workforce/pure";
import { OneOnOneInputSchema } from "@/lib/people/one-on-ones";
import { EmployeeDocMetaSchema } from "@/lib/people/documents";
import { LeaveRequestSchema } from "@/lib/workforce/leave";
import { JournalInputSchema } from "@/lib/ledger/journal";
import { zodToJsonSchema } from "@/lib/public-api/openapi";

const REAL = ["2028-02-29", "2026-12-31", "0001-01-01"];
const NOT_REAL = ["2026-02-30", "2026-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "0000-01-01", "2026-1-1", "2026-01-01T00:00:00Z", "tomorrow", ""];

describe("CalendarDate", () => {
  it.each(REAL)("accepts %s", (v) => {
    expect(CalendarDate.parse(v)).toBe(v);
    expect(isValidYmd(v)).toBe(true);
  });

  it.each(NOT_REAL)("refuses %j with one plain message", (v) => {
    const r = CalendarDate.safeParse(v);
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.message)).toEqual(["Pick a real date"]);
    expect(isValidYmd(v)).toBe(false);
  });

  it("isValidYmd refuses values that are not text", () => {
    for (const v of [null, undefined, 20260101, new Date()]) expect(isValidYmd(v)).toBe(false);
  });

  it("still documents its shape in the API reference", () => {
    expect(zodToJsonSchema(CalendarDate)).toMatchObject({ type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
  });

  it("is what the forms use", () => {
    const day = "2026-02-30";
    const paths = (r: { success: boolean; error?: { issues: Array<{ path: PropertyKey[] }> } }) => r.error?.issues.map((i) => i.path.join("."));
    expect(paths(OneOnOneInputSchema.safeParse({ with_user_id: "u", held_on: day }))).toEqual(["held_on"]);
    expect(paths(EmployeeDocMetaSchema.safeParse({ staff_id: "s", title: "ID", expires_on: day }))).toEqual(["expires_on"]);
    expect(paths(LeaveRequestSchema.safeParse({ staff_id: "s", kind: "vacation", starts_on: day, ends_on: "2026-03-02" }))).toEqual(["starts_on"]);
    const line = { account_id: "a", debit_minor: 0, credit_minor: 0 };
    expect(paths(JournalInputSchema.safeParse({ entry_date: day, lines: [line, line] }))).toEqual(["entry_date"]);
  });
});
