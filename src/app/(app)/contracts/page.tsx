"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { FileSignature } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Banner, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { RepositoryTab } from "@/components/contracts/repository";
import { ApprovalsTab, RenewalsTab } from "@/components/contracts/queues";
import { ClausesTab, RulesTab, TemplatesTab } from "@/components/contracts/library";
import type { Notice } from "@/components/contracts/shared";

type Tab = "repository" | "approvals" | "renewals" | "clauses" | "templates" | "rules";
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: "repository", label: "All contracts" },
  { id: "approvals", label: "My approvals" },
  { id: "renewals", label: "Renewals" },
  { id: "clauses", label: "Clause library" },
  { id: "templates", label: "Templates" },
  { id: "rules", label: "Approval rules" },
];

export default function ContractsPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Contracts"><Loading label="Loading contracts…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = TABS.some((t) => t.id === raw) ? (raw as Tab) : "repository";
  const openId = search.get("id");
  const [notice, setNotice] = useState<Notice | null>(null);
  const setTab = (t: Tab) => router.replace(t === "repository" ? "/contracts" : `/contracts?tab=${t}`);
  return (
    <PageContainer wide title="Contracts" description="Draft from your clause library, route for approval, send for e-signature and never miss a notice deadline." icon={<FileSignature className="h-5 w-5" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      <Tabs id="ctr-tabs" label="Contracts" value={tab} onChange={setTab} className="mb-4 w-fit max-w-full" tabs={TABS} />
      {TABS.map((t) => (
        <TabPanel key={t.id} id="ctr-tabs" value={t.id} className={cn(tab !== t.id && "hidden")}>
          {tab === t.id && t.id === "repository" && <RepositoryTab notify={setNotice} initialOpenId={openId} />}
          {tab === t.id && t.id === "approvals" && <ApprovalsTab notify={setNotice} />}
          {tab === t.id && t.id === "renewals" && <RenewalsTab notify={setNotice} />}
          {tab === t.id && t.id === "clauses" && <ClausesTab notify={setNotice} />}
          {tab === t.id && t.id === "templates" && <TemplatesTab notify={setNotice} />}
          {tab === t.id && t.id === "rules" && <RulesTab notify={setNotice} />}
        </TabPanel>
      ))}
    </PageContainer>
  );
}
