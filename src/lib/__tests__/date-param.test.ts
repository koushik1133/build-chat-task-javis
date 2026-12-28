import { expect, it } from "vitest";
import { dateOrNull } from "@/lib/date-param";

it("keeps real dates as typed and drops everything else", () => {
  for (const ok of ["2026-12-28", "2024-02-29", "2026-12-28T10:00:00.000Z", "2026-12-28T10:00:00+05:30"]) expect(dateOrNull(ok)).toBe(ok);
  for (const bad of ["2026-13-45", "2026-02-31", "0000-01-01", "-1", "99999999999999999999", "' OR '1'='1", "2026-12-28Tnoon", "", null, undefined]) expect(dateOrNull(bad)).toBeNull();
});
