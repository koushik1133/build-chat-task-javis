"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { KeyRound } from "lucide-react";
import { Banner, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { PageContainer } from "@/components/page-container";
import { useFormat } from "@/components/i18n/provider";
import { HireTab } from "@/components/property/hire-tab";
import { LeasingTab } from "@/components/property/leasing-tab";
import { MaintenanceTab } from "@/components/property/maintenance-tab";
import { PortfolioTab } from "@/components/property/portfolio-tab";
import { RentTab } from "@/components/property/rent-tab";
import { useLoad, type Notice } from "@/components/property/shared";
import { StaysTab } from "@/components/property/stays-tab";
import { cn } from "@/lib/utils";

const TABS = [
  { id: "portfolio", label: "Portfolio" },
  { id: "leasing", label: "Leasing" },
  { id: "rent", label: "Rent" },
  { id: "maintenance", label: "Maintenance" },
  { id: "stays", label: "Stays" },
  { id: "hire", label: "Hire" },
] as const;
type Tab = (typeof TABS)[number]["id"];

interface Overview {
  org_slug: string | null;
  units: number;
  occupancy_pct: number;
  revenue: Array<{ currency: string; amount_minor: number }>;
  arrears: Array<{ currency: string; total_minor: number }>;
  new_applications: number;
  open_repairs: number;
  awaiting_approval: number;
  can_approve: boolean;
}

export default function PropertyPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Property"><Loading label="Loading property…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const raw = useSearchParams().get("tab");
  const tab: Tab = TABS.some((t) => t.id === raw) ? (raw as Tab) : "portfolio";
  const [notice, setNotice] = useState<Notice | null>(null);
  const { data: o, reload } = useLoad<Overview>("/api/property/overview");
  const { money } = useFormat();
  const notify = (n: Notice) => {
    setNotice(n);
    void reload();
  };
  const sums = (list: Array<{ currency: string; amount: number }> | undefined) => (list?.length ? list.map((x) => money(x.amount, x.currency)).join(", ") : "—");
  return (
    <PageContainer wide title="Property" description="Homes, leases, rent, repairs, nightly stays, and vehicle and equipment hire." icon={<KeyRound className="h-5 w-5" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      <dl className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Occupied, last 30 days" value={o ? `${o.occupancy_pct}%` : "—"} hint={o ? `${o.units} unit${o.units === 1 ? "" : "s"}` : undefined} />
        <Stat label="Revenue, last 30 days" value={sums(o?.revenue.map((r) => ({ currency: r.currency, amount: r.amount_minor })))} />
        <Stat label="Behind on rent" value={sums(o?.arrears.filter((a) => a.total_minor > 0).map((a) => ({ currency: a.currency, amount: a.total_minor })))} warn={Boolean(o?.arrears.some((a) => a.total_minor > 0))} />
        <Stat label="To do" value={o ? String(o.new_applications + o.open_repairs) : "—"} hint={o ? `${o.new_applications} application${o.new_applications === 1 ? "" : "s"}, ${o.open_repairs} repair${o.open_repairs === 1 ? "" : "s"}${o.awaiting_approval ? `, ${o.awaiting_approval} to approve` : ""}` : undefined} />
      </dl>
      <div className="mb-4 overflow-x-auto">
        <Tabs id="property-tabs" label="Property" value={tab} onChange={(t: Tab) => router.replace(t === "portfolio" ? "/property" : `/property?tab=${t}`)} className="w-fit" tabs={TABS} />
      </div>
      {TABS.map((t) => (
        <TabPanel key={t.id} id="property-tabs" value={t.id} className={cn(tab !== t.id && "hidden")}>
          {tab === t.id && t.id === "portfolio" && <PortfolioTab notify={notify} orgSlug={o?.org_slug ?? null} />}
          {tab === t.id && t.id === "leasing" && <LeasingTab notify={notify} />}
          {tab === t.id && t.id === "rent" && <RentTab notify={notify} />}
          {tab === t.id && t.id === "maintenance" && <MaintenanceTab notify={notify} canApprove={o?.can_approve ?? false} />}
          {tab === t.id && t.id === "stays" && <StaysTab notify={notify} />}
          {tab === t.id && t.id === "hire" && <HireTab notify={notify} />}
        </TabPanel>
      ))}
    </PageContainer>
  );
}

function Stat({ label, value, hint, warn = false }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("mt-1 text-lg font-semibold tabular-nums", warn && "text-red-600 dark:text-red-400")}>{value}</dd>
      {hint && <dd className="text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}
