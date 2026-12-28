"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Handshake } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { api } from "@/components/finance/shared";
import { CommissionsTab } from "@/components/sales/commissions-tab";
import { ForecastTab } from "@/components/sales/forecast-tab";
import { FormsTab } from "@/components/sales/forms-tab";
import { PipelineTab } from "@/components/sales/pipeline-tab";
import { ScoringTab } from "@/components/sales/scoring-tab";
import { errorText, type Notice, type SalesMeta } from "@/components/sales/shared";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";

const TABS = ["pipeline", "forecast", "forms", "scoring", "commissions"] as const;
type Tab = (typeof TABS)[number];
const LABELS: Record<Tab, string> = { pipeline: "Pipeline", forecast: "Forecast", forms: "Forms", scoring: "Scoring", commissions: "Commissions" };

export default function SalesPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Sales"><Loading label="Loading sales…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = (TABS as readonly string[]).includes(raw ?? "") ? (raw as Tab) : "pipeline";
  const [meta, setMeta] = useState<SalesMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setMeta(await api<SalesMeta>("/api/sales/meta"));
    } catch (e) {
      setError(errorText(e, "Could not load sales"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const setTab = (t: Tab) => router.replace(t === "pipeline" ? "/sales" : `/sales?tab=${t}`);
  return (
    <PageContainer wide title="Sales" description="Forms that bring leads in, scores that rank them, deals, forecast and commissions." icon={<Handshake className="h-5 w-5" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      <Tabs id="sales-tabs" label="Sales" value={tab} onChange={setTab} className="mb-4 w-fit" tabs={TABS.map((id) => ({ id, label: LABELS[id] }))} />
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !meta ? (
        <Loading label="Loading sales…" />
      ) : (
        <TabPanel id="sales-tabs" value={tab}>
          {tab === "pipeline" && <PipelineTab meta={meta} notify={setNotice} reload={load} />}
          {tab === "forecast" && <ForecastTab meta={meta} />}
          {tab === "forms" && <FormsTab meta={meta} notify={setNotice} initialForm={search.get("form")} />}
          {tab === "scoring" && <ScoringTab meta={meta} notify={setNotice} />}
          {tab === "commissions" && <CommissionsTab meta={meta} notify={setNotice} />}
        </TabPanel>
      )}
    </PageContainer>
  );
}
