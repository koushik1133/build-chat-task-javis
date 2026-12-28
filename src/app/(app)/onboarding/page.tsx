import { requireUser } from "@/lib/supabase/server";
import { requireScope, ScopeError } from "@/lib/auth/scope";
import nextDynamic from "next/dynamic";
import { Loading } from "@/components/ui/feedback";
import { NoAccess } from "@/components/no-access";

// 500+ line wizard used once per workspace: code-split so /onboarding does not inflate the shared (app) chunk.
const OnboardingWizard = nextDynamic(() => import("./onboarding-wizard").then((m) => m.OnboardingWizard), { loading: () => <Loading label="Loading setup…" /> });

export const dynamic = "force-dynamic";

/** /onboarding — guided setup wizard. Re-runnable; every step is idempotent server-side. */
export default async function OnboardingPage() {
  await requireUser();
  // Every step saves workspace settings, so a role that may not change them is told before it fills anything in.
  try {
    await requireScope({ area: "settings", edit: true });
  } catch (err) {
    if (err instanceof ScopeError && err.code === "FORBIDDEN") return <NoAccess title="Set up your workspace" />;
    throw err;
  }
  return <OnboardingWizard />;
}
