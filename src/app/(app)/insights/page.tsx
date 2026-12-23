import { requireScope, ScopeError } from "@/lib/auth/scope";
import { NoAccess } from "@/components/no-access";
import { insightTabs } from "@/lib/nav/page-areas";
import { InsightsView } from "./insights-view";

export const dynamic = "force-dynamic";

/** /insights: only the tools this role may read are offered, so nobody meets a refusal inside the page. */
export default async function InsightsPage() {
  let scope;
  try {
    scope = await requireScope();
  } catch (err) {
    if (err instanceof ScopeError) return <NoAccess title="Insights" />;
    throw err;
  }
  const allowed = insightTabs((area) => scope.can(area));
  return allowed.length > 0 ? <InsightsView allowed={allowed} /> : <NoAccess title="Insights" />;
}
