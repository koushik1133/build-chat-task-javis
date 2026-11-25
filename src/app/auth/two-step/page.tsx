import { redirect } from "next/navigation";
import { ChallengeForm } from "@/components/security/challenge-form";
import { isSafeRelativePath } from "@/lib/safe-next";
import { verifiedFactorCount } from "@/lib/security/claims";
import { setTwoStepMirror } from "@/lib/security/session-state";
import { createClient, getSessionGate } from "@/lib/supabase/server";

function target(next: string | string[] | undefined): string {
  const v = Array.isArray(next) ? next[0] : next;
  return v && isSafeRelativePath(v) && !v.startsWith("/auth/") && !v.startsWith("/login") ? v : "/home";
}

/** The second step after sign in. */
export default async function TwoStepPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const next = target((await searchParams).next);
  const gate = await getSessionGate();
  if (gate === "revoked") redirect("/login?signed_out=1");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  // The auth server no longer knows a factor (removed elsewhere): nothing to ask for.
  if (verifiedFactorCount(user) === 0) {
    await setTwoStepMirror(user.id, false).catch(() => undefined);
    redirect(next);
  }
  const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (data?.currentLevel === "aal2") redirect(next);
  return (
    <>
      <h1 className="mb-1 text-lg font-semibold">Two step sign in</h1>
      <p className="mb-4 text-sm text-muted-foreground">Enter a code to finish signing in{user.email ? <> as <bdi>{user.email}</bdi></> : null}.</p>
      <ChallengeForm next={next} />
    </>
  );
}
