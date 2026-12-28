import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { Timestamp } from "@/lib/validation/timestamp";
import { TaskCreate, TimerStop } from "@/lib/public-api/schemas";

describe("Timestamp", () => {
  it.each([
    ["2026-05-01T10:00Z", "2026-05-01T10:00:00Z"],
    ["2026-05-01T10:00:00+0530", "2026-05-01T10:00:00+05:30"],
    ["2026-05-01T10:00-0800", "2026-05-01T10:00:00-08:00"],
    ["2026-05-01T10:00:00.123456+0530", "2026-05-01T10:00:00.123456+05:30"],
    ["2028-02-29T10:00Z", "2028-02-29T10:00:00Z"],
    // Already standard: passed on as sent.
    ["2026-05-01T10:00:00Z", "2026-05-01T10:00:00Z"],
    ["2026-05-01T10:00:00.5+05:30", "2026-05-01T10:00:00.5+05:30"],
  ])("reads %s as %s", (sent, kept) => {
    expect(Timestamp.parse(sent)).toBe(kept);
    expect(Number.isNaN(Date.parse(kept))).toBe(false);
  });

  it.each(["2026-02-30T10:00Z", "2026-02-29T10:00:00+0530", "2026-13-01T10:00Z", "2026-05-01T24:00Z", "2026-05-01T10:60Z", "2026-05-01T10:00+2500", "2026-05-01T10:00:00", "2026-05-01", "2026-05-01T10:00.5Z", "tomorrow", ""])(
    "refuses %j",
    (sent) => {
      const r = Timestamp.safeParse(sent);
      expect(r.success).toBe(false);
      expect(r.error?.issues).toHaveLength(1);
    }
  );

  it("is what public API requests are read with", () => {
    expect(TaskCreate.parse({ title: "Call", due_at: "2026-05-01T10:00+0530" }).due_at).toBe("2026-05-01T10:00:00+05:30");
    expect(TaskCreate.parse({ title: "Call", due_at: null }).due_at).toBeNull();
    expect(TimerStop.parse({ ended_at: "2026-05-01T10:00Z" }).ended_at).toBe("2026-05-01T10:00:00Z");
  });

  it("is what every shared schema and agent tool uses", () => {
    const uses = execFileSync("git", ["grep", "--untracked", "-lF", "z.string().datetime(", "--", "src/lib"], { encoding: "utf8" }).trim().split("\n");
    expect(uses.filter((f) => f && !f.startsWith("src/lib/validation/"))).toEqual([]);
  });
});
