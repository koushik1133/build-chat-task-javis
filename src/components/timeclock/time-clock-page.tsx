"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Clock, FileText } from "lucide-react";
import { I18nProvider } from "@/components/i18n/provider";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Banner, Empty, ErrorState, Loading, SkeletonList } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import type { Locale } from "@/lib/i18n/core";
import type { Messages } from "@/lib/i18n";
import type { FixDTO } from "@/lib/timeclock/fixes";
import type { ClockPolicy, ClockState } from "@/lib/timeclock/pure";
import { fmtDateTime, jsonFetch, money } from "@/components/workforce/shared";
import { ClockPanel, type PanelResult } from "./clock-panel";
import { DevicesTab } from "./devices-tab";
import { FixesTab } from "./fixes-tab";
import { PayRunsTab } from "./pay-runs-tab";
import { SettingsTab } from "./settings-tab";
import { TeamNowTab } from "./team-now-tab";

type Tab = "me" | "now" | "fixes" | "pay" | "devices" | "settings";
export type Notify = (tone: "success" | "error", text: string) => void;

interface Me {
  role: string;
  can_view_team: boolean;
  can_manage_team: boolean;
}

export function TimeClockPage(props: { locale: Locale; messages: Messages; timezone: string }) {
  return (
    <Suspense fallback={<PageContainer wide title="Time clock"><Loading label="Loading time clock…" /></PageContainer>}>
      <Inner {...props} />
    </Suspense>
  );
}

function Inner({ locale, messages, timezone }: { locale: Locale; messages: Messages; timezone: string }) {
  const router = useRouter();
  const search = useSearchParams();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const notify: Notify = useCallback((tone, text) => setNotice({ tone, text }), []);

  const load = useCallback(async () => {
    setError(null);
    try {
      setMe(await jsonFetch<Me>("/api/people/me", { fallback: "Could not load your profile" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load your profile");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const admin = me?.role === "owner" || me?.role === "admin";
  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "me", label: "My time" },
    ...(me?.can_view_team ? ([{ id: "now", label: "Team now" }, { id: "fixes", label: "Missed punches" }] as const) : []),
    ...(admin ? ([{ id: "pay", label: "Pay runs" }] as const) : []),
    ...(me?.can_view_team ? ([{ id: "devices", label: "Kiosks and PINs" }] as const) : []),
    ...(admin ? ([{ id: "settings", label: "Settings" }] as const) : []),
  ];
  const raw = search.get("tab");
  const tab: Tab = tabs.find((x) => x.id === raw)?.id ?? "me";

  return (
    <PageContainer wide title="Time clock" description="Clock in and out, breaks, missed punches, pay runs and payslips." icon={<Clock className="h-6 w-6 text-primary" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !me ? (
        <SkeletonList count={4} itemClassName="h-14" label="Loading time clock…" />
      ) : (
        <>
          <Tabs id="time-clock" label="Time clock sections" tabs={tabs} value={tab} onChange={(t) => router.replace(t === "me" ? "/time-clock" : `/time-clock?tab=${t}`)} className="mb-4 w-full overflow-x-auto sm:w-fit" />
          <TabPanel id="time-clock" value={tab}>
            {tab === "me" && <MyTime locale={locale} messages={messages} timezone={timezone} />}
            {tab === "now" && <TeamNowTab timezone={timezone} />}
            {tab === "fixes" && <FixesTab timezone={timezone} canDecide={me.can_manage_team} notify={notify} />}
            {tab === "pay" && <PayRunsTab notify={notify} />}
            {tab === "devices" && <DevicesTab canEdit={me.can_manage_team} notify={notify} />}
            {tab === "settings" && <SettingsTab notify={notify} />}
          </TabPanel>
        </>
      )}
    </PageContainer>
  );
}

interface MyData {
  staff: { id: string; name: string } | null;
  state: ClockState;
  policy: ClockPolicy;
  fixes: FixDTO[];
  payslips: Array<{ id: string; period_from: string; period_to: string; pay_date: string | null; gross_minor: number; currency: string }>;
}

function MyTime({ locale, messages, timezone }: { locale: Locale; messages: Messages; timezone: string }) {
  const [data, setData] = useState<MyData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setData(await jsonFetch<MyData>("/api/time-clock/me", { fallback: "Could not load your time" }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load your time");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function send(body: Record<string, unknown>): Promise<PanelResult> {
    const res = await fetch("/api/time-clock/me", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    const out = (await res?.json().catch(() => null)) as { error?: string } | null;
    if (!res?.ok) return { ok: false, code: out?.error };
    await load();
    return { ok: true };
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <SkeletonList count={3} itemClassName="h-16" label="Loading your time…" />;
  if (!data.staff) return <Empty icon={<Clock className="h-6 w-6" aria-hidden />} title="You are not set up to clock in yet" text="Your login needs a staff profile. Add yourself under Workforce, Staff, or ask a manager to do it." action={<Button asChild variant="outline" touch><a href="/workforce">Open Workforce</a></Button>} />;

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section aria-label="Clock" className="rounded-xl border border-border bg-card p-4">
        <I18nProvider locale={locale} messages={messages} timezone={timezone}>
          <ClockPanel
            state={data.state}
            policy={data.policy}
            act={(action, extra) => send({ action, ...extra })}
            sendFix={(fix) => send({ action: "request_fix", fix })}
            withdraw={() => send({ action: "withdraw_location_consent" })}
          />
        </I18nProvider>
      </section>
      <div className="space-y-6">
        <section aria-labelledby="my-fixes">
          <h2 id="my-fixes" className="mb-2 text-sm font-semibold">My requests</h2>
          {data.fixes.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">No requests yet.</p>
          ) : (
            <ul className="space-y-2">
              {data.fixes.map((f) => (
                <li key={f.id} className="flex items-start justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="block">{fmtDateTime(f.clock_in ?? f.current?.clock_in ?? f.created_at, timezone)} – {f.clock_out ?? f.current?.clock_out ? fmtDateTime((f.clock_out ?? f.current?.clock_out) as string, timezone) : "open"}</span>
                    <span dir="auto" className="block break-words text-xs text-muted-foreground">{f.reason}{f.decision_note ? ` · ${f.decision_note}` : ""}</span>
                  </span>
                  <Pill tone={f.status === "approved" ? "success" : f.status === "rejected" ? "danger" : "warning"}>{f.status}</Pill>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="my-slips">
          <h2 id="my-slips" className="mb-2 text-sm font-semibold">My payslips</h2>
          {data.payslips.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">Payslips appear here once a pay run is approved.</p>
          ) : (
            <ul className="space-y-2">
              {data.payslips.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm">
                  <span className="min-w-0">
                    <span className="block">{p.period_from} – {p.period_to}</span>
                    <span className="block text-xs tabular-nums text-muted-foreground">Gross {money(p.gross_minor, p.currency)}</span>
                  </span>
                  <a href={`/api/workforce/payslips/${p.id}?download=1`} className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    <FileText className="h-4 w-4" aria-hidden /> PDF<span className="sr-only"> for {p.period_from} to {p.period_to}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
