import { describe, expect, it } from "vitest";
import * as run from "@/app/api/import/run/route";
import * as guided from "@/app/api/import/guided/route";

describe("POST /api/import/run", () => {
  it("is the guided import, so the two can never drift apart", () => {
    expect(run.POST).toBe(guided.POST);
  });

  it("keeps its own literal route settings, which Next.js reads from this file", () => {
    expect(run.runtime).toBe("nodejs");
    expect(run.dynamic).toBe("force-dynamic");
    expect(run.maxDuration).toBe(guided.maxDuration);
  });
});
