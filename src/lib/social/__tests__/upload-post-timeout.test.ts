import { afterEach, expect, it, vi } from "vitest";
import { publishPost } from "@/lib/social/upload-post";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("warns that a post may be online when the network never confirmed it", async () => {
  vi.stubEnv("UPLOAD_POST_API_KEY", "test");
  vi.stubGlobal("fetch", vi.fn(async () => { throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }));
  const r = await publishPost({ profile: "brand", platforms: ["x"], caption: "hi" });
  expect(r.ok).toBe(false);
  expect(r.error).toMatch(/may already be online/);
});
