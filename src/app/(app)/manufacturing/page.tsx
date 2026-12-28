"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Factory, MonitorSmartphone } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Banner, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { OrdersTab } from "@/components/manufacturing/orders-tab";
import { BomsTab } from "@/components/manufacturing/boms-tab";
import { PlannerTab } from "@/components/manufacturing/planner-tab";
import { LotsTab } from "@/components/manufacturing/lots-tab";
import type { Notice } from "@/components/manufacturing/shared";

type Tab = "orders" | "boms" | "planner" | "lots";
const TABS: Tab[] = ["orders", "boms", "planner", "lots"];

export default function ManufacturingPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Manufacturing"><Loading label="Loading manufacturing…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = TABS.includes(raw as Tab) ? (raw as Tab) : "orders";
  const [notice, setNotice] = useState<Notice | null>(null);
  const go = (patch: Record<string, string | null>) => {
    const sp = new URLSearchParams(search.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    router.replace(`/manufacturing${sp.toString() ? `?${sp}` : ""}`);
  };
  return (
    <PageContainer
      wide
      title="Manufacturing"
      description="Bills of materials, production orders, planning and lot traceability."
      icon={<Factory className="h-5 w-5" aria-hidden />}
      actions={<Button asChild variant="outline" size="sm" touch><Link href="/manufacturing/floor"><MonitorSmartphone className="h-4 w-4" aria-hidden /> Shop floor</Link></Button>}
    >
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      <Tabs id="mfg-tabs" label="Manufacturing sections" value={tab} onChange={(t) => go({ tab: t === "orders" ? null : t, order: null, bom: null, lot: null })} className="mb-4 w-fit max-w-full overflow-x-auto" tabs={[{ id: "orders", label: "Production orders" }, { id: "boms", label: "Bills of materials" }, { id: "planner", label: "Planner" }, { id: "lots", label: "Lots & traceability" }]} />
      <TabPanel id="mfg-tabs" value={tab}>
        {tab === "orders" && <OrdersTab selectedId={search.get("order")} onSelect={(id) => go({ order: id })} notify={setNotice} />}
        {tab === "boms" && <BomsTab selectedId={search.get("bom")} onSelect={(id) => go({ bom: id })} notify={setNotice} />}
        {tab === "planner" && <PlannerTab notify={setNotice} />}
        {tab === "lots" && <LotsTab selectedId={search.get("lot")} onSelect={(id) => go({ lot: id })} />}
      </TabPanel>
    </PageContainer>
  );
}
