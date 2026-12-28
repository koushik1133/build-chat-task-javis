import { randomUUID } from "crypto";
import { recordUsage } from "@/lib/llm/metering";
import { createAdminClient } from "@/lib/supabase/server";

const IMAGE_MODEL = "gpt-image-2.6-flare";
/** The public bucket the logos are in: a post's picture has to open without signing in. */
const BUCKET = "branding";

/**
 * Draws a picture for a social post, keeps it in the workspace's own folder and returns its address. The image service
 * sends the picture itself, not a link. Null when there is no key or anything fails: a post is fine without one.
 */
export async function createPostImage(dataId: string, prompt: string): Promise<string | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key || !prompt.trim()) return null;
  try {
    const res = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: IMAGE_MODEL, prompt: prompt.slice(0, 900), n: 1, size: "1024x1024", quality: "low", output_format: "jpeg", output_compression: 85 }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      console.warn("[social] image request failed:", res.status);
      return null;
    }
    const reply = await res.json();
    await recordUsage(dataId, {
      feature: "generate",
      provider: "openai",
      model: IMAGE_MODEL,
      promptTokens: Number(reply?.usage?.input_tokens) || 0,
      completionTokens: Number(reply?.usage?.output_tokens) || 0,
    });
    const b64 = reply?.data?.[0]?.b64_json;
    if (typeof b64 !== "string" || !b64) return null;
    const storage = createAdminClient().storage;
    const path = `${dataId}/social-${randomUUID()}.jpg`;
    const { error } = await storage.from(BUCKET).upload(path, Buffer.from(b64, "base64"), { contentType: "image/jpeg" });
    if (error) {
      console.warn("[social] image not stored:", error.message);
      return null;
    }
    return storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  } catch (err) {
    console.warn("[social] image failed:", err instanceof Error ? err.message : err);
    return null;
  }
}
