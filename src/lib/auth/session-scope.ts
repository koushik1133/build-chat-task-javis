import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionSecurity } from "@/lib/supabase/server";
import { loadOrgPolicy } from "@/lib/security/session-state";
import { policyOutcome, TwoStepError } from "@/lib/security/two-step-policy";
import { requestMemo } from "@/lib/request-cache";
import { queryOne } from "@/lib/dsql";
import { ORG_COOKIE } from "@/lib/auth/scope";

/**
 * Cheap org resolution for Server Components that already hold a session.
 *
 * Reads the active-workspace cookie and, when it points at an org the user is
 * an active member of, returns that org's owner id (the key its data lives
 * under). Falls back to the user's own id, which is the personal workspace.
 * Unlike `requireScope()` this makes no auth network call and never inserts.
 *
 * The workspace's two step policy is applied here too, so a page that loads
 * data on the server cannot be reached around it.
 */
export async function resolveDataId(userId: string): Promise<string> {
  const dataId = await activeDataId(userId);
  await enforceTwoStepPolicy(userId, dataId);
  return dataId;
}

const memoPolicy = requestMemo((dataId: string) => loadOrgPolicy(dataId));

/** Sends a page to the set-up screen, and fails an API call with TwoStepError. A policy that cannot be read throws. */
async function enforceTwoStepPolicy(userId: string, dataId: string): Promise<void> {
  const policy = await memoPolicy(dataId);
  if (!policy.requireTwoStep) return;
  const s = await getSessionSecurity();
  const outcome = s && s.userId === userId ? policyOutcome(policy, s) : "challenge_required";
  if (outcome === "ok" || outcome === "grace") return;
  const err = new TwoStepError(outcome === "challenge_required" ? "two_step_required" : "two_step_setup_required");
  const path = await headers().then((h) => h.get("x-pathname") ?? "", () => "");
  if (path.startsWith("/api/")) throw err;
  redirect(`${err.url}?next=${encodeURIComponent(path && !path.startsWith("/auth/") ? path : "/home")}`);
}

async function activeDataId(userId: string): Promise<string> {
  let wanted: string | null = null;
  try {
    wanted = (await cookies()).get(ORG_COOKIE)?.value ?? null;
  } catch {
    wanted = null;
  }
  if (!wanted) return userId;

  const row = await queryOne<{ owner_user_id: string }>(
    `SELECT o.owner_user_id
       FROM memberships m JOIN organizations o ON o.id = m.org_id
      WHERE m.user_id = $1 AND m.org_id = $2 AND m.status = 'active'`,
    [userId, wanted]
  ).catch(() => null);
  return row?.owner_user_id ?? userId;
}
