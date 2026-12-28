import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listBuckets: vi.fn(), upload: vi.fn(), remove: vi.fn(), query: vi.fn(), queryOne: vi.fn(), upsertChunks: vi.fn(), deleteFile: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: () => ({ storage: { listBuckets: mocks.listBuckets, createBucket: vi.fn(), from: () => ({ upload: mocks.upload, remove: mocks.remove }) } }),
}));
vi.mock("@/lib/dsql", () => ({ query: mocks.query, queryOne: mocks.queryOne }));
vi.mock("@/lib/pinecone", () => ({ upsertChunks: mocks.upsertChunks, deleteFile: mocks.deleteFile }));
vi.mock("@/lib/auth/scope", () => ({ requireScope: async () => ({ dataId: "org1", userId: "u1", role: "owner" }), scopeErrorResponse: () => null }));

import { checkFileStorage } from "@/lib/files/storage-check";
import { POST } from "@/app/api/files/route";

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.listBuckets.mockResolvedValue({ data: [{ name: "files" }], error: null });
  mocks.upload.mockResolvedValue({ error: null });
  mocks.remove.mockResolvedValue({ error: null });
  mocks.query.mockResolvedValue([]);
  mocks.queryOne.mockResolvedValue({ id: "f1" });
  mocks.deleteFile.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("checkFileStorage", () => {
  it("is fine when the buckets can be listed", async () => {
    expect(await checkFileStorage()).toEqual({ ok: true });
  });
  it("names the setting when Supabase refuses the key, or shows no bucket", async () => {
    mocks.listBuckets.mockResolvedValueOnce({ data: null, error: { message: "Invalid API key" } });
    expect(await checkFileStorage()).toEqual({ ok: false, error: "Supabase refused SUPABASE_SERVICE_ROLE_KEY: Invalid API key" });
    mocks.listBuckets.mockResolvedValueOnce({ data: [], error: null });
    expect(await checkFileStorage()).toMatchObject({ ok: false, error: expect.stringContaining("SUPABASE_SERVICE_ROLE_KEY") });
  });
  it("gives up after three seconds", async () => {
    vi.useFakeTimers();
    mocks.listBuckets.mockReturnValueOnce(new Promise(() => undefined));
    const result = checkFileStorage();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await result).toEqual({ ok: false, error: "File storage did not answer in time." });
  });
});

describe("POST /api/files", () => {
  const send = () => {
    const form = new FormData();
    form.append("file", new File(["The shop opens at nine."], "notes.txt", { type: "text/plain" }));
    return POST(new Request("http://localhost/api/files", { method: "POST", body: form }));
  };
  it("keeps the file when it could be indexed", async () => {
    expect((await send()).status).toBe(200);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });
  it("leaves nothing behind when it could not be indexed", async () => {
    mocks.upsertChunks.mockRejectedValueOnce(new Error("index down"));
    expect((await send()).status).toBe(502);
    expect(mocks.query).toHaveBeenCalledWith("DELETE FROM files WHERE id = $1 AND user_id = $2", ["f1", "org1"]);
    expect(mocks.remove).toHaveBeenCalledWith([mocks.upload.mock.calls[0][0]]);
  });
});
