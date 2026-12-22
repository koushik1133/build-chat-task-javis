import { redirect } from "next/navigation";
import { getServerSession, getSessionGate } from "@/lib/supabase/server";
import { firstHomeSummary } from "@/lib/home/first-summary";
import { HomeDashboard } from "./home-dashboard";
import { YourDashboardLink } from "@/components/reports/your-dashboard-link";

export const dynamic = "force-dynamic";

/**
 * /home — the "today" view. The first summary is built here and streamed into the page (loading.tsx shows until it
 * arrives), so the numbers do not wait for scripts to load and then ask. `requireScope()` inside is what guards the
 * data; the session read is only for the greeting and reuses the check the layout already made.
 */
export default async function HomePage() {
  const [session, initialSummary] = await Promise.all([getServerSession(), firstHomeSummary()]);
  // A device signed out from somewhere else: moving here inside the app does not run the layout again, so check here.
  if (!session && (await getSessionGate()) === "revoked") redirect("/login?signed_out=1");
  const user = session?.user;
  const name = (user?.user_metadata?.full_name as string | undefined)?.split(" ")[0] ?? user?.email?.split("@")[0] ?? null;
  return (
    <>
      <YourDashboardLink />
      <HomeDashboard firstName={name} initialSummary={initialSummary} />
    </>
  );
}
