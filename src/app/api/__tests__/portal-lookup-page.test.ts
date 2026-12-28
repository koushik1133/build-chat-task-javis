import { expect, it } from "vitest";
import { lookupProblem } from "@/app/p/c/lookup/[org]/lookup-client";

it("says a link is on its way only when the request was taken", () => {
  expect(lookupProblem(202)).toBeNull();
  expect(lookupProblem(429)).toBe("public.lookup.rateLimited");
  expect(lookupProblem(503)).toBe("public.lookup.unavailable");
  expect(lookupProblem(500)).toBe("public.common.somethingWrong");
});
