import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/dsql", () => ({ query: vi.fn(), queryOne: vi.fn(), withRetry: (fn: () => unknown) => fn(), transaction: vi.fn() }));
vi.mock("@/lib/auth/scope", async (orig) => {
  const actual = await orig<typeof import("@/lib/auth/scope")>();
  return { ...actual, requireScope: vi.fn(async () => { throw new actual.ScopeError("UNAUTHORIZED"); }) };
});

import { NextRequest } from "next/server";
import { readCappedText } from "@/lib/request-limits";

const url = "http://localhost/x";
/** A body sent in pieces, with no content-length; `seen.pulled` counts the pieces that were asked for. */
function chunked(chunks: Uint8Array[]) {
  const seen = { pulled: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (seen.pulled >= chunks.length) return c.close();
      c.enqueue(chunks[seen.pulled++]);
    },
    cancel() { seen.cancelled = true; },
  });
  const init = { method: "POST", body, duplex: "half" as const };
  return { init, seen };
}

describe("readCappedText", () => {
  it("stops reading a chunked body once it passes the limit", async () => {
    const { init, seen } = chunked(Array.from({ length: 100 }, () => new Uint8Array(1000)));
    expect(await readCappedText(new Request(url, init), 5000)).toBeNull();
    expect(seen.pulled).toBeLessThan(20);
    // Newer Node versions pass the cancel on to the source a moment after the read is refused.
    await vi.waitFor(() => expect(seen.cancelled).toBe(true));
  });

  it("decodes characters split across chunks, and accepts a body exactly at the limit", async () => {
    const bytes = new TextEncoder().encode("héllo 你好 🎉");
    const { init } = chunked([...bytes].map((b) => new Uint8Array([b])));
    expect(await readCappedText(new Request(url, init), bytes.length)).toBe("héllo 你好 🎉");
  });

  it("reads an empty body as blank text and refuses a declared size over the limit unread", async () => {
    expect(await readCappedText(new Request(url, { method: "POST" }), 10)).toBe("");
    const big = new Request(url, { method: "POST", headers: { "content-length": "11" }, body: "x" });
    expect(await readCappedText(big, 10)).toBeNull();
    expect(big.bodyUsed).toBe(false);
  });
});

describe("importing a file without being signed in", () => {
  it.each(["guided", "preview", "run"])("/api/import/%s answers 401 without reading the file", async (name) => {
    const route = name === "guided" ? await import("@/app/api/import/guided/route") : name === "preview" ? await import("@/app/api/import/preview/route") : await import("@/app/api/import/run/route");
    const req = new NextRequest(url, { method: "POST", body: JSON.stringify({ csv: "a\n1", target: "crm_contacts" }) });
    const res = await route.POST(req);
    expect(res.status).toBe(401);
    expect(req.bodyUsed).toBe(false);
  });
});
