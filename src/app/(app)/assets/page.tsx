"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { HardDrive } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Banner, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { RegisterTab } from "@/components/assets/register-tab";
import { MaintenanceTab } from "@/components/assets/maintenance-tab";
import type { Notice } from "@/components/manufacturing/shared";

type Tab = "register" | "maintenance";
const TABS: Tab[] = ["register", "maintenance"];

export default function AssetsPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Assets"><Loading label="Loading assets…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = TABS.includes(raw as Tab) ? (raw as Tab) : "register";
  const [notice, setNotice] = useState<Notice | null>(null);
  const go = (patch: Record<string, string | null>) => {
    const sp = new URLSearchParams(search.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    router.replace(`/assets${sp.toString() ? `?${sp}` : ""}`);
  };
  return (
    <PageContainer wide title="Assets" description="Your equipment and vehicles: what they are worth, servicing and labels." icon={<HardDrive className="h-5 w-5" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      <Tabs id="asset-tabs" label="Asset sections" value={tab} onChange={(t) => go({ tab: t === "register" ? null : t, asset: null })} className="mb-4 w-fit" tabs={[{ id: "register", label: "Register" }, { id: "maintenance", label: "Maintenance" }]} />
      <TabPanel id="asset-tabs" value={tab}>
        {tab === "register" && <RegisterTab selected={search.get("asset")} onSelect={(id) => go({ asset: id })} notify={setNotice} />}
        {tab === "maintenance" && <MaintenanceTab notify={setNotice} onOpenAsset={(id) => go({ tab: null, asset: id })} />}
      </TabPanel>
    </PageContainer>
  );
}
