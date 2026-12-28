import { createAdminClient } from "@/lib/supabase/server";

export type StorageState = { ok: true } | { ok: false; error: string };

const TIMEOUT_MS = 3_000;

/**
 * Can this deployment save uploads? Asks Supabase for the list of buckets, which only the secret key may read
 * (a public key gets an empty list or a refusal). Server only; the message never contains a key.
 */
export async function checkFileStorage(): Promise<StorageState> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { data, error } = await Promise.race([
      createAdminClient().storage.listBuckets(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timed out")), TIMEOUT_MS);
      }),
    ]);
    if (error) return { ok: false, error: `Supabase refused SUPABASE_SERVICE_ROLE_KEY: ${error.message.slice(0, 120)}` };
    // A new project has no buckets; a public key also sees none. The first upload makes the bucket.
    return data.length ? { ok: true } : { ok: false, error: "No storage bucket is visible: nothing was uploaded yet, or SUPABASE_SERVICE_ROLE_KEY is not the secret key." };
  } catch (err) {
    return { ok: false, error: err instanceof Error && err.message === "timed out" ? "File storage did not answer in time." : "File storage could not be reached." };
  } finally {
    clearTimeout(timer);
  }
}
