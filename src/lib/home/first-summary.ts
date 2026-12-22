import { redirect } from "next/navigation";
import { requireScope } from "@/lib/auth/scope";
import { getSessionGate } from "@/lib/supabase/server";
import type { HomeSummary } from "./kpis";
import { buildHomeSummary } from "./summary";

/**
 * The summary the /home page sends with its first HTML, under exactly the checks GET /api/home/summary makes: the
 * same scope, the same role gating. Null when it cannot be built (not signed in, second step owed, database down);
 * the screen then asks the API, which says why.
 *
 * A device that was signed out from somewhere else goes to the sign-in page instead: moving to Home inside the app
 * does not run the layout again, so this is the check that sees it.
 */
export async function firstHomeSummary(): Promise<HomeSummary | null> {
  // Outside the try: a redirect is thrown, and must not be swallowed.
  if ((await getSessionGate().catch(() => "ok" as const)) === "revoked") redirect("/login?signed_out=1");
  try {
    const scope = await requireScope({});
    return await buildHomeSummary({ dataId: scope.dataId, userId: scope.userId, can: (area, edit) => scope.can(area, edit) });
  } catch (err) {
    console.warn("[home] first summary not rendered:", err instanceof Error ? err.message : err);
    return null;
  }
}
