import { describe, expect, it } from "vitest";
import { sessionStart } from "../session-start";
import { addedText } from "../../../memberships/added-text";

describe("adding one session to a repeating class", () => {
  it("reads the time on the timetable's clock, whatever this device is set to", () => {
    expect(sessionStart("2026-01-12", "18:00", "Asia/Kolkata").toISOString()).toBe("2026-01-12T12:30:00.000Z");
    expect(sessionStart("2026-07-13", "18:00", "America/New_York").toISOString()).toBe("2026-07-13T22:00:00.000Z");
  });
});

describe("what staff are told after adding a member", () => {
  const base = { who: "Ann", plan: "Gold", owes: true, emailed: true } as const;
  it("never claims an email went to a customer who has no address", () => {
    expect(addedText({ ...base, payment: "invoice", emailed: false })).not.toContain("was emailed");
    expect(addedText({ ...base, payment: "pay_link", emailed: false })).toContain("copy the pay link");
    expect(addedText({ ...base, payment: "invoice" })).toContain("An invoice was emailed");
  });
  it("does not speak of payment on a free plan", () => {
    expect(addedText({ ...base, payment: "pay_link", owes: false })).toBe("Ann is now a member of Gold.");
  });
});
