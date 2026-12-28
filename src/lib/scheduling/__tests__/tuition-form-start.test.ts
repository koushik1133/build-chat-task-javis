import { describe, expect, it } from "vitest";
import { tuitionFormStart } from "../tuition-form.shared";

describe("tuition form start date", () => {
  it("keeps the date in use while billing runs", () => {
    expect(tuitionFormStart({ on: true, start_date: "2026-01-05" }, "2026-03-10")).toBe("2026-01-05");
  });

  it("offers today once billing was stopped or never set, so the time it was off is not billed", () => {
    expect(tuitionFormStart({ on: false, start_date: "2026-01-05" }, "2026-03-10")).toBe("2026-03-10");
    expect(tuitionFormStart(null, "2026-03-10")).toBe("2026-03-10");
  });
});
