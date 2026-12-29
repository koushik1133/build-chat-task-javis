import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RepeatOutcome, SeriesSection } from "../repeat-booking-dialog";
import { DueBackList, overdueText, parseRebookDays, sendSummary, sendableShown } from "../due-back-panel";
import type { DueBackPerson } from "@/lib/calendar/due-back-pure";

const noop = () => undefined;
const section = (over: { later?: number; id?: string | null; canEdit?: boolean }) =>
  renderToStaticMarkup(
    React.createElement(SeriesSection, {
      booking: { status: "confirmed", booking_type_id: "t1" },
      series: { id: over.id === undefined ? "s1" : over.id, freq: "weekly", later: over.later ?? 0, staff_id: null, staff_name: null, timezone: "UTC" },
      canEdit: over.canEdit ?? true, busy: false, onRepeat: noop, onMoveLater: noop, onCancelLater: noop,
    })
  );

describe("repeating bookings", () => {
  it("offers later-visit changes on a series and Repeat on a single booking", () => {
    expect(section({ later: 3 })).toContain("Cancel this and later visits");
    expect(section({ later: 3 })).toContain("3 later visits booked.");
    expect(section({ id: null })).toContain("Repeat</button>");
  });
  it("shows people who can only look the facts without buttons", () => {
    const html = section({ later: 3, canEdit: false });
    expect(html).toContain("Part of a series, every week");
    expect(html).not.toContain("<button");
    expect(section({ id: null, canEdit: false })).toBe("");
  });
  it("lists the dates booked and the dates left out with the reason", () => {
    const html = renderToStaticMarkup(React.createElement(RepeatOutcome, { hasEmail: true, timezone: "UTC", result: { bookings: [{ id: "b", starts_at: "2026-07-08T10:00:00Z" }], skipped: [{ starts_at: "2026-07-15T10:00:00Z", reason: "conflict" }] } }));
    expect(html).toContain("1 visit booked.");
    expect(html).toMatch(/8/);
    expect(html).toMatch(/15/);
    expect(html).toContain("already taken");
  });
});

describe("due back", () => {
  const p: DueBackPerson = { booking_id: "b", contact_id: "c", name: "Ana", email: "a@example.com", phone: null, booking_type_id: "t", service: "Cut", last_visit: "2026-11-01T10:00:00Z", days_overdue: 3, asked_at: null, bookable: true };
  const list = (person: DueBackPerson, canEdit = true) => renderToStaticMarkup(React.createElement(DueBackList, { people: [person], timezone: "UTC", canEdit, busy: false, onSend: noop, onBook: noop }));
  it("shows Send only for somebody who can be asked, and nothing to press for viewers", () => {
    expect(list(p)).toContain("Send Ana a message");
    expect(list({ ...p, asked_at: "2026-12-01T10:00:00Z" })).not.toContain("Send Ana a message");
    expect(list({ ...p, email: null })).toContain("no email address");
    expect(list(p, false)).not.toContain("<button");
  });
  it("writes to several people only when they are on the screen", () => {
    const people = [{ ...p, booking_id: "asked", asked_at: "2026-12-01T10:00:00Z" }, { ...p, booking_id: "seen" }, { ...p, booking_id: "further down" }];
    expect(sendableShown(people, 2).map((x) => x.booking_id)).toEqual(["seen"]);
  });
  it("words the result and the days", () => {
    expect([overdueText(0), overdueText(1), overdueText(9)]).toEqual(["due today", "1 day overdue", "9 days overdue"]);
    expect(sendSummary({ sent: [{ booking_id: "b", name: "Ana" }], skipped: [{ booking_id: "x", name: "Ben", reason: "no_consent" }] })).toEqual({ tone: "warn", text: "1 message sent.", left: ["Ben: has not agreed to marketing emails."] });
  });
  it("reads the days field", () => {
    expect([parseRebookDays(""), parseRebookDays("42"), parseRebookDays("0"), parseRebookDays("731"), parseRebookDays("1.5")]).toEqual([null, 42, undefined, undefined, undefined]);
  });
});
