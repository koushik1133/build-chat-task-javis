import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const upload = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({
  createAdminClient: () => ({ storage: { from: (b: string) => ({ upload: (...a: unknown[]) => upload(b, ...a), getPublicUrl: (p: string) => ({ data: { publicUrl: `https://files.test/${b}/${p}` } }) }) } }),
}));
const recordUsage = vi.hoisted(() => vi.fn(async () => 0));
vi.mock("@/lib/llm/metering", () => ({ recordUsage }));
import { createPostImage } from "@/lib/social/post-image";

const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubEnv("OPENAI_API_KEY", "k");
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  fetchMock.mockReset();
  upload.mockReset().mockResolvedValue({ error: null });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("createPostImage", () => {
  it("stores the picture in the workspace's folder and returns its address", async () => {
    fetchMock.mockResolvedValue(Response.json({ data: [{ b64_json: Buffer.from("jpg").toString("base64") }], usage: { input_tokens: 9, output_tokens: 200 } }));
    const url = await createPostImage("ws1", "a cake");
    expect(url).toMatch(/^https:\/\/files\.test\/branding\/ws1\/social-[0-9a-f-]{36}\.jpg$/);
    expect(upload.mock.calls[0][2].toString()).toBe("jpg");
    expect(recordUsage).toHaveBeenCalledWith("ws1", expect.objectContaining({ provider: "openai", promptTokens: 9, completionTokens: 200 }));
  });

  it("goes without a picture when there is no key or a step fails", async () => {
    fetchMock.mockResolvedValue(new Response("no", { status: 400 }));
    expect(await createPostImage("ws1", "a cake")).toBeNull();
    fetchMock.mockResolvedValue(Response.json({ data: [{ b64_json: "aGk=" }] }));
    upload.mockResolvedValue({ error: { message: "no bucket" } });
    expect(await createPostImage("ws1", "a cake")).toBeNull();
    fetchMock.mockClear();
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(await createPostImage("ws1", "a cake")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
