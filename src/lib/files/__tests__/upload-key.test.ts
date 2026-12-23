import { describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({ uploads: [] as Array<{ bucket: string; path: string; contentType?: string }> }));
vi.mock("@/lib/auth/scope", () => ({ requireScope: vi.fn(async () => ({ dataId: "ws-mine" })), scopeErrorResponse: () => null }));
vi.mock("@/lib/dsql", () => ({ query: vi.fn(async () => []), queryOne: vi.fn(async () => ({ id: "f1" })) }));
vi.mock("@/lib/pinecone", () => ({ upsertChunks: vi.fn(async () => undefined), deleteFile: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: () => ({
    storage: {
      listBuckets: async () => ({ data: [{ name: "files" }] }),
      createBucket: async () => ({}),
      from: (bucket: string) => ({
        upload: async (path: string, _buf: Buffer, opts: { contentType?: string }) => {
          stored.uploads.push({ bucket, path, contentType: opts.contentType });
          return { error: null };
        },
      }),
    },
  }),
}));

import { POST } from "@/app/api/files/route";
import { fileStorageKey, isOwnFileKey } from "@/lib/files/storage-key";

const HOSTILE = [
  "../../../../branding/VICTIM/planted.html",
  "../../../VICTIM/planted.txt",
  "%2e%2e/%2e%2e/%2e%2e/%2e%2e/attachments/VICTIM/x.txt",
  "..\\..\\VICTIM\\planted.txt",
  "..",
];
const KEY = /^ws-mine\/[0-9a-f-]{36}(-[A-Za-z0-9_-][A-Za-z0-9._-]*)?$/;

async function upload(name: string, type: string) {
  const form = new FormData();
  form.append("file", new File(["<h1>hello there</h1>"], name, { type }));
  return POST(new Request("http://localhost/api/files", { method: "POST", body: form }));
}

describe("uploading a knowledge file", () => {
  it("keeps every name inside the uploader's own folder", async () => {
    for (const name of HOSTILE) {
      stored.uploads.length = 0;
      const res = await upload(name, "text/html");
      expect(res.status, name).toBe(200);
      expect(stored.uploads).toHaveLength(1);
      expect(stored.uploads[0].bucket).toBe("files");
      expect(stored.uploads[0].path, name).toMatch(KEY);
      expect(stored.uploads[0].path).not.toContain("%");
      expect(stored.uploads[0].contentType).toBe("application/octet-stream");
    }
  });

  it("keeps a readable label and the plain types", async () => {
    expect(fileStorageKey("ws-mine", "Price list (2026).csv")).toMatch(/^ws-mine\/[0-9a-f-]{36}-Price_list_2026_\.csv$/);
    stored.uploads.length = 0;
    await upload("notes.txt", "text/plain");
    expect(stored.uploads[0].contentType).toBe("text/plain");
  });

  it("never removes another folder's object for an old row", () => {
    expect(isOwnFileKey("ws-mine", "ws-mine/1700000000-old name.pdf")).toBe(true);
    expect(isOwnFileKey("ws-mine", "ws-mine/1700000000-../../VICTIM/a.txt")).toBe(false);
    expect(isOwnFileKey("ws-mine", "ws-mine/..")).toBe(false);
    expect(isOwnFileKey("ws-mine", "ws-other/a.txt")).toBe(false);
  });
});
