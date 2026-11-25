import { describe, expect, it } from "vitest";
import { DEFAULT_MATRIX } from "@/lib/auth/roles";

describe("till permissions", () => {
  it("lets members work a till without billing rights", () => {
    expect(DEFAULT_MATRIX.member.pos).toEqual({ view: true, edit: true });
    expect(DEFAULT_MATRIX.member.billing.edit).toBe(false);
  });
  it("keeps viewers read-only", () => {
    expect(DEFAULT_MATRIX.viewer.pos).toEqual({ view: true, edit: false });
  });
});
