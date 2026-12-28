"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { PageContainer } from "@/components/page-container";
import { api } from "@/components/finance/shared";
import { CampaignsTab } from "@/components/reputation/campaigns-tab";
import { InboxTab } from "@/components/reputation/inbox-tab";
import { SourcesTab } from "@/components/reputation/sources-tab";
import { OverviewTab } from "@/components/reputation/overview-tab";
import { WallTab } from "@/components/reputation/wall-tab";
import type { ReputationSummary } from "@/lib/reputation/reviews";

type Tab = "inbox" | "trend" | "requests" | "sources" | "wall";
const TAB_IDS: readonly Tab[] = ["inbox", "trend", "requests", "sources", "wall"];
interface FeedbackRow { id: string; contact_name: string | null; message: string; ticket_id: string | null; created_at: string }

const CONNECT_ERRORS: Record<string, string> = {
  not_configured: "Connecting is not set up on this server yet.",
  declined: "The connection was declined.",
  invalid_state: "The sign-in link was invalid or expired. Try again.",
  exchange_failed: "The connection could not be completed. Try again.",
};

export default function ReputationPage() {
  const [tab, setTab] = useState<Tab>("inbox");
  const [summary, setSummary] = useState<ReputationSummary | null>(null);
  const [feedback, setFeedback] = useState<FeedbackRow[]>([]);
  const [slug, setSlug] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const t = sp.get("tab");
    if (t && (TAB_IDS as readonly string[]).includes(t)) setTab(t as Tab);
    const err = sp.get("error");
    if (err) setNotice({ tone: "error", text: CONNECT_ERRORS[err] ?? "The connection failed." });
    else if (sp.get("connected")) setNotice({ tone: "success", text: "Connected. Choose the location to collect reviews from." });
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ summary: ReputationSummary; feedback: FeedbackRow[]; org_slug: string }>("/api/reputation/summary");
      setSummary(r.summary);
      setFeedback(r.feedback);
      setSlug(r.org_slug);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load reviews.");
    }
  }, []);
  useEffect(() => { void load(); }, [load, tick]);
  const refresh = useCallback(() => setTick((n) => n + 1), []);

  return (
    <PageContainer
      wide
      title="Reputation"
      description="Every review in one inbox, replies you approve, and fair review requests after finished work."
      tooltip="Connect a review source or add reviews by hand, answer them, and ask customers for feedback. Everyone gets the same public link."
      className="pb-24"
      actions={<Button variant="outline" size="icon" touch onClick={refresh} aria-label="Refresh reviews"><RefreshCw className="h-4 w-4" aria-hidden /></Button>}
    >
      <Tabs
        id="reputation"
        label="Reputation section"
        tabs={[
          { id: "inbox" as const, label: "Inbox", count: summary?.unreplied || undefined },
          { id: "trend" as const, label: "Trend" },
          { id: "requests" as const, label: "Requests" },
          { id: "sources" as const, label: "Sources" },
          { id: "wall" as const, label: "Review wall" },
        ]}
        value={tab}
        onChange={setTab}
        className="mb-4 w-full sm:w-fit"
      />
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>}
      <TabPanel id="reputation" value={tab}>
        {error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : !summary ? (
          <Loading label="Loading reviews…" className="rounded-xl border border-border bg-card" />
        ) : tab === "inbox" ? (
          <InboxTab key={tick} onNotice={setNotice} onChanged={() => void load()} />
        ) : tab === "trend" ? (
          <OverviewTab summary={summary} feedback={feedback} />
        ) : tab === "requests" ? (
          <CampaignsTab onNotice={setNotice} />
        ) : tab === "sources" ? (
          <SourcesTab onNotice={setNotice} onChanged={() => void load()} />
        ) : (
          <WallTab slug={slug} onNotice={setNotice} />
        )}
      </TabPanel>
    </PageContainer>
  );
}
