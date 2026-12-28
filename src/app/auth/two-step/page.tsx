import { redirect } from "next/navigation";
import { ChallengeForm } from "@/components/security/challenge-form";
import { isSafeRelativePath } from "@/lib/safe-next";
import { verifiedFactorIds } from "@/lib/security/claims";
import { activeFactorIds } from "@/lib/security/session-state";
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
  if (gate === "signed_out") redirect(`/login?next=${encodeURIComponent(next)}`);
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  // Nothing (more) to ask for, for example an authenticator removed elsewhere or one this app never accepted. The route
  // handler decides again and stops the middleware from sending the browser back here.
  const ours = await activeFactorIds(user.id);
  if (gate === "ok" || !verifiedFactorIds(user).some((id) => ours.has(id))) redirect(`/api/account/two-step/continue?next=${encodeURIComponent(next)}`);
  return (
    <>
      <h1 className="mb-1 text-lg font-semibold">Two step sign in</h1>
      <p className="mb-4 text-sm text-muted-foreground">Enter a code to finish signing in{user?.email ? <> as <bdi>{user.email}</bdi></> : null}.</p>
      <ChallengeForm next={next} />
    </>
  );
}
