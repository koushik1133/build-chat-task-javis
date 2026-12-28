import { requireScope, ScopeError } from "@/lib/auth/scope";
import { collectBusinessData } from "@/lib/studio/business-data";
import { isLlmConfigured } from "@/lib/llm";
import { StudioEditor } from "@/components/studio/editor";
import { StudioDenied } from "@/components/studio/denied";

export const dynamic = "force-dynamic";

export default async function StudioSitePage({ params }: { params: Promise<{ siteId: string }> }) {
  const { siteId } = await params;
  let scope;
  try {
    scope = await requireScope({ area: "sites" });
  } catch (err) {
    if (err instanceof ScopeError) return <StudioDenied code={err.code} />;
    throw err;
  }
  const data = await collectBusinessData(scope.dataId);
  return <StudioEditor siteId={siteId} data={data} aiReady={isLlmConfigured()} canEdit={scope.can("sites", true)} />;
}
