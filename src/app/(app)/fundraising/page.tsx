"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { HandHeart } from "lucide-react";
import { Banner, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { PageContainer } from "@/components/page-container";
import { api } from "@/components/finance/shared";
import { fmtMinorMoney as fmtMoney } from "@/lib/money/minor";
import { cn } from "@/lib/utils";
import { CampaignsTab } from "@/components/fundraising/campaigns-tab";
import { DonationsTab } from "@/components/fundraising/donations-tab";
import { DonorsTab, PledgesTab, RecurringTab } from "@/components/fundraising/people-tabs";
import { GiftAidTab, ReceiptsTab, SettingsTab } from "@/components/fundraising/admin-tabs";
import type { Notice } from "@/components/fundraising/shared";

const TABS = [
  { id: "campaigns", label: "Campaigns" },
  { id: "donations", label: "Donations" },
  { id: "donors", label: "Donors" },
  { id: "recurring", label: "Recurring" },
  { id: "pledges", label: "Pledges" },
  { id: "receipts", label: "Receipts" },
  { id: "gift-aid", label: "Gift Aid" },
  { id: "settings", label: "Settings" },
] as const;
type Tab = (typeof TABS)[number]["id"];

interface Summary {
  totals: Array<{ currency: string; total_minor: number; net_minor: number; gifts: number }>;
  last_30_days: Array<{ currency: string; total_minor: number; gifts: number }>;
  donors: number;
  recurring: { active: number; failing: number };
  pledges: { open: number; overdue: number };
}

export default function FundraisingPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Fundraising"><Loading label="Loading fundraising…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = TABS.some((t) => t.id === raw) ? (raw as Tab) : "campaigns";
  const [notice, setNotice] = useState<Notice | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const setTab = (t: Tab) => router.replace(t === "campaigns" ? "/fundraising" : `/fundraising?tab=${t}`);

  const loadSummary = useCallback(async () => {
    try {
      setSummary(await api<Summary>("/api/fundraising/summary"));
    } catch {
      setSummary(null);
    }
  }, []);
  useEffect(() => {
    void loadSummary();
  }, [loadSummary, tab]);

  const notify = (n: Notice) => {
    setNotice(n);
    void loadSummary();
  };
  const main = summary?.totals[0];
  const recent = summary?.last_30_days.find((x) => x.currency === main?.currency);
  return (
    <PageContainer wide title="Fundraising" description="Campaigns, donations, donors, regular gifts, pledges, tax receipts and Gift Aid." icon={<HandHeart className="h-5 w-5" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      <dl className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Raised (all time)" value={main ? fmtMoney(main.total_minor, main.currency) : "—"} hint={main ? `${main.gifts} gift${main.gifts === 1 ? "" : "s"}` : undefined} />
        <Stat label="Last 30 days" value={recent ? fmtMoney(recent.total_minor, recent.currency) : main ? fmtMoney(0, main.currency) : "—"} hint={recent ? `${recent.gifts} gifts` : undefined} />
        <Stat label="Donors" value={summary ? String(summary.donors) : "—"} />
        <Stat label="Regular gifts" value={summary ? String(summary.recurring.active) : "—"} hint={summary?.recurring.failing ? `${summary.recurring.failing} failing` : undefined} warn={Boolean(summary?.recurring.failing)} />
      </dl>
      <div className="mb-4 overflow-x-auto">
        <Tabs id="fund-tabs" label="Fundraising" value={tab} onChange={setTab} className="w-fit" tabs={TABS} />
      </div>
      {TABS.map((t) => (
        <TabPanel key={t.id} id="fund-tabs" value={t.id} className={cn(tab !== t.id && "hidden")}>
          {tab === t.id && t.id === "campaigns" && <CampaignsTab notify={notify} />}
          {tab === t.id && t.id === "donations" && <DonationsTab notify={notify} />}
          {tab === t.id && t.id === "donors" && <DonorsTab notify={notify} />}
          {tab === t.id && t.id === "recurring" && <RecurringTab notify={notify} />}
          {tab === t.id && t.id === "pledges" && <PledgesTab notify={notify} />}
          {tab === t.id && t.id === "receipts" && <ReceiptsTab notify={notify} />}
          {tab === t.id && t.id === "gift-aid" && <GiftAidTab notify={notify} />}
          {tab === t.id && t.id === "settings" && <SettingsTab notify={notify} />}
        </TabPanel>
      ))}
    </PageContainer>
  );
}

function Stat({ label, value, hint, warn = false }: { label: string; value: string; hint?: string; warn?: boolean }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-lg font-semibold tabular-nums">{value}</dd>
      {hint && <dd className={cn("text-xs", warn ? "text-red-600 dark:text-red-400" : "text-muted-foreground")}>{hint}</dd>}
    </div>
  );
}
