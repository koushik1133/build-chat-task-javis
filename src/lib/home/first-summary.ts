import { requireScope } from "@/lib/auth/scope";
import type { HomeSummary } from "./kpis";
import { buildHomeSummary } from "./summary";

/**
 * The summary the /home page sends with its first HTML, under exactly the checks GET /api/home/summary makes: the
 * same scope, the same role gating. Null when it cannot be built (not signed in, second step owed, database down);
 * the screen then asks the API, which says why.
 */
export async function firstHomeSummary(): Promise<HomeSummary | null> {
  try {
    const scope = await requireScope({});
    return await buildHomeSummary({ dataId: scope.dataId, userId: scope.userId, can: (area, edit) => scope.can(area, edit) });
  } catch (err) {
    console.warn("[home] first summary not rendered:", err instanceof Error ? err.message : err);
    return null;
  }
}
