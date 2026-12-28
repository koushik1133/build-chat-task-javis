import { requireScope, ScopeError } from "@/lib/auth/scope";
import { collectBusinessData } from "@/lib/studio/business-data";
import { isLlmConfigured } from "@/lib/llm";
import { StudioStart } from "@/components/studio/start";
import { StudioDenied } from "@/components/studio/denied";

export const dynamic = "force-dynamic";

export default async function BuildPage() {
  let scope;
  try {
    scope = await requireScope({ area: "sites" });
  } catch (err) {
    if (err instanceof ScopeError) return <StudioDenied code={err.code} />;
    throw err;
  }
  const data = await collectBusinessData(scope.dataId);
  return <StudioStart data={data} aiReady={isLlmConfigured()} canEdit={scope.can("sites", true)} />;
}
