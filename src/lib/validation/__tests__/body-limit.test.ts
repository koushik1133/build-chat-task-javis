import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import nextConfig from "../../../../next.config";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments/types";

const FORM = 64 * 1024;
const limit = Number(/^(\d+)mb$/.exec(String(nextConfig.experimental?.proxyClientMaxBodySize))?.[1]) * 1024 * 1024;

describe("request body limit in front of the API routes", () => {
  it("lets through the largest single file the screens allow, with the form around it", () => {
    expect(limit).toBeGreaterThanOrEqual(MAX_ATTACHMENT_BYTES + FORM);
  });

  it("lets through a home application with every document it may carry", () => {
    // A route file may only export its handlers, so its limits are read from the source.
    const route = readFileSync("src/app/api/property/public/[org]/[unit]/apply/route.ts", "utf8");
    const files = Number(/const MAX_FILES = (\d+);/.exec(route)?.[1]);
    const mb = Number(/const MAX_FILE = (\d+) \* 1024 \* 1024;/.exec(route)?.[1]);
    expect(limit).toBeGreaterThanOrEqual(files * mb * 1024 * 1024 + FORM);
  });
});
