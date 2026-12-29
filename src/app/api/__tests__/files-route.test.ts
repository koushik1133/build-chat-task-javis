import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn(async () => []), queryOne: vi.fn(async () => null) }));
vi.mock("@/lib/dsql", () => db);
vi.mock("@/lib/auth/scope", () => ({ requireScope: async () => ({ dataId: "org1", userId: "u1" }), scopeErrorResponse: () => null }));
vi.mock("@/lib/supabase/server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/chunk", () => ({ extractText: vi.fn(), chunkText: vi.fn() }));
vi.mock("@/lib/pinecone", () => ({ upsertChunks: vi.fn(), deleteFile: vi.fn() }));

import { DELETE, POST } from "@/app/api/files/route";

const url = "http://localhost/api/files";
const MB = 1024 * 1024;

describe("/api/files", () => {
  beforeEach(() => db.queryOne.mockClear());

  it("answers 400 to a body that is not a form, and to a form without a file", async () => {
    const json = await POST(new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(json.status).toBe(400);
    expect(await json.json()).toEqual({ error: "Send the file as a form upload" });
    const form = new FormData();
    form.append("note", "hi");
    expect((await POST(new Request(url, { method: "POST", body: form }))).status).toBe(400);
  });

  it("refuses a declared size over the limit without reading the body", async () => {
    const req = new Request(url, { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x", "content-length": String(20 * MB) }, body: "x" });
    expect((await POST(req)).status).toBe(413);
    expect(req.bodyUsed).toBe(false);
  });

  it("stops reading an upload that hides its size once it passes the limit", async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent === 0) c.enqueue(new TextEncoder().encode('--x\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\n'));
        if (sent >= 60) return c.close();
        sent++;
        c.enqueue(new Uint8Array(MB));
      },
    });
    const init: RequestInit & { duplex: "half" } = { method: "POST", headers: { "content-type": "multipart/form-data; boundary=x" }, body, duplex: "half" };
    expect((await POST(new Request(url, init))).status).toBe(413);
    expect(sent).toBeLessThan(25);
  });

  it("answers 404 to an id that cannot be a file, without asking the database", async () => {
    for (const id of ["abc", 5, null]) {
      const res = await DELETE(new Request(url, { method: "DELETE", body: JSON.stringify({ id }) }));
      expect(res.status).toBe(404);
    }
    expect(db.queryOne).not.toHaveBeenCalled();
  });
});
