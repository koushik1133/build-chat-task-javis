import { createAdminClient } from "@/lib/supabase/server";

/** The server has no usable Supabase admin key. Admin actions must stop here, never fall through to a weaker key. */
export class AdminKeyError extends Error {
  constructor(public readonly reason: "missing" | "not_service_role") {
    super(
      reason === "missing"
        ? "SUPABASE_SERVICE_ROLE_KEY is not set on the server, so account administration is unavailable."
        : "SUPABASE_SERVICE_ROLE_KEY on the server is not a service role key (it looks like a public key), so account administration is unavailable."
    );
    this.name = "AdminKeyError";
  }
}

/** What kind of key is this? Legacy keys are JWTs with a `role`; newer ones carry a prefix. */
export function serviceKeyProblem(key: string | null | undefined): "missing" | "not_service_role" | null {
  const k = key?.trim() ?? "";
  if (!k) return "missing";
  if (k.startsWith("sb_secret_")) return null;
  if (k.startsWith("sb_publishable_")) return "not_service_role";
  const parts = k.split(".");
  if (parts.length !== 3) return "not_service_role";
  try {
    const p = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { role?: unknown };
    return p.role === "service_role" ? null : "not_service_role";
  } catch {
    return "not_service_role";
  }
}

/** Admin auth API, or AdminKeyError. Never returns a client built on a public key. */
export function requireAdminAuth() {
  const problem = serviceKeyProblem(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (problem) throw new AdminKeyError(problem);
  return createAdminClient().auth.admin;
}

export function adminKeyStatus(): { ok: boolean; detail: string | null } {
  const problem = serviceKeyProblem(process.env.SUPABASE_SERVICE_ROLE_KEY);
  return problem ? { ok: false, detail: new AdminKeyError(problem).message } : { ok: true, detail: null };
}
