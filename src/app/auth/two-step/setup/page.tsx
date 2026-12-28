import { redirect } from "next/navigation";
import { SetupGate } from "@/components/security/setup-gate";
import { listUserOrgs } from "@/lib/auth/scope";
import { isSafeRelativePath } from "@/lib/safe-next";
import { getServerSession, getSessionGate } from "@/lib/supabase/server";

/** A workspace requires two step sign in and this person has not set it up yet. */
export default async function TwoStepSetupPage({ searchParams }: { searchParams: Promise<{ next?: string | string[] }> }) {
  const raw = (await searchParams).next;
  const v = Array.isArray(raw) ? raw[0] : raw;
  const next = v && isSafeRelativePath(v) && !v.startsWith("/auth/") ? v : "/home";
  const gate = await getSessionGate();
  if (gate === "challenge") redirect(`/auth/two-step?next=${encodeURIComponent(next)}`);
  const session = await getServerSession();
  if (!session) redirect(gate === "revoked" ? "/login?signed_out=1" : `/login?next=${encodeURIComponent(next)}`);
  const orgs = await listUserOrgs(session.user.id);
  const personal = orgs.find((o) => o.owner_user_id === session.user.id)?.id ?? null;
  return (
    <>
      <h1 className="mb-1 text-lg font-semibold">Set up two step sign in</h1>
      <p className="mb-4 text-sm text-muted-foreground">The workspace you opened requires it. It takes about a minute.</p>
      <SetupGate next={next} personalOrgId={personal} others={orgs.map((o) => ({ id: o.id, name: o.name }))} />
    </>
  );
}
