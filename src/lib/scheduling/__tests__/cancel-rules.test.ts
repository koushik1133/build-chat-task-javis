import { describe, expect, it } from "vitest";
import { cancelDecision, type CancelFacts } from "../cancel-rules";

const now = new Date("2026-06-10T12:00:00Z");
const before = "2026-06-10T18:00:00Z";
const after = "2026-06-10T09:00:00Z";
const facts = (over: Partial<CancelFacts> = {}): CancelFacts => ({ actor: "customer", seatStatus: "booked", sessionStatus: "scheduled", startsAt: before, now, ...over });

describe("customer link", () => {
  it("cancels a booked seat of a class that has not started, and the credit goes back", () => {
    expect(cancelDecision(facts())).toEqual({ ok: true, noop: false, refundCredit: true });
  });
  it("cannot cancel once the class started", () => {
    const d = cancelDecision(facts({ startsAt: after }));
    expect(d).toMatchObject({ ok: false, code: "class_started", status: 409 });
  });
  it("cannot cancel the minute the class starts", () => {
    expect(cancelDecision(facts({ startsAt: now }))).toMatchObject({ ok: false, code: "class_started" });
  });
  it("cannot cancel after the class ended or was marked completed", () => {
    expect(cancelDecision(facts({ startsAt: "2026-06-09T09:00:00Z" }))).toMatchObject({ ok: false });
    expect(cancelDecision(facts({ sessionStatus: "completed" }))).toMatchObject({ ok: false, code: "class_started" });
  });
  it("cannot cancel an attended or no-show seat, even before the class time", () => {
    expect(cancelDecision(facts({ seatStatus: "attended" }))).toMatchObject({ ok: false, code: "seat_closed" });
    expect(cancelDecision(facts({ seatStatus: "no_show" }))).toMatchObject({ ok: false, code: "seat_closed" });
  });
  it("an already cancelled seat is a no-op, not an error and not a second refund", () => {
    expect(cancelDecision(facts({ seatStatus: "cancelled", startsAt: after }))).toEqual({ ok: true, noop: true, refundCredit: false });
  });
});

describe("staff", () => {
  it("before the class: the credit goes back", () => {
    expect(cancelDecision(facts({ actor: "staff" }))).toEqual({ ok: true, noop: false, refundCredit: true });
  });
  it("after the class started: the credit is kept without a reason", () => {
    expect(cancelDecision(facts({ actor: "staff", startsAt: after }))).toEqual({ ok: true, noop: false, refundCredit: false });
    expect(cancelDecision(facts({ actor: "staff", startsAt: after, reason: "   " }))).toMatchObject({ refundCredit: false });
  });
  it("after the class started: a reason gives the credit back", () => {
    expect(cancelDecision(facts({ actor: "staff", startsAt: after, reason: "Instructor was ill" }))).toEqual({ ok: true, noop: false, refundCredit: true });
  });
  it("leaves an attended seat alone", () => {
    expect(cancelDecision(facts({ actor: "staff", seatStatus: "attended", startsAt: after }))).toEqual({ ok: true, noop: true, refundCredit: false });
  });
});

describe("system", () => {
  it("always gives the credit back", () => {
    expect(cancelDecision(facts({ actor: "system", startsAt: after }))).toEqual({ ok: true, noop: false, refundCredit: true });
  });
});
