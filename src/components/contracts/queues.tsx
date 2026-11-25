"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarClock, CheckSquare } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { fmtDate, fmtMoney } from "@/lib/money/format";
import { CONTRACT_TYPE_LABELS, type ApprovalStepDTO, type ContractDTO, type ContractType } from "@/lib/contracts/types";
import { ContractDrawer } from "./drawer";
import { ContractStatusPill, errText, type Notify } from "./shared";

type QueueItem = ApprovalStepDTO & { contract: { id: string; number: string; title: string; counterparty_name: string | null; value_minor: number; currency: string; contract_type: string } };

export function ApprovalsTab({ notify }: { notify: Notify }) {
  const [queue, setQueue] = useState<QueueItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setQueue((await api<{ queue: QueueItem[] }>("/api/contracts/approvals")).queue);
    } catch (e) {
      setError(errText(e, "Could not load approvals"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!queue) return <Loading label="Loading approvals…" />;
  return (
    <div className="space-y-3">
      {queue.length === 0 ? (
        <Empty icon={<CheckSquare className="h-5 w-5" aria-hidden />} title="Nothing waiting for you" text="Contracts routed to you by an approval rule appear here." />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {queue.map((q) => (
            <li key={q.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">{q.contract.number} · {q.contract.title}</p>
                <p className="text-xs text-muted-foreground">{q.contract.counterparty_name ?? "—"} · {CONTRACT_TYPE_LABELS[q.contract.contract_type as ContractType] ?? q.contract.contract_type} · step {q.step_index + 1} · waiting since {fmtDate(q.created_at)}</p>
              </div>
              <div className="flex items-center gap-3">
                <span className="tabular-nums">{fmtMoney(q.contract.value_minor, q.contract.currency)}</span>
                <Button size="sm" touch onClick={() => setOpenId(q.contract.id)} aria-label={`Review ${q.contract.number}`}>Review</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {openId && <ContractDrawer id={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} notify={notify} />}
    </div>
  );
}

type Renewal = ContractDTO & { days_to_end: number; days_to_notice: number | null };
type View = "list" | "calendar";

export function RenewalsTab({ notify }: { notify: Notify }) {
  const [rows, setRows] = useState<Renewal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("list");
  const [openId, setOpenId] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await api<{ renewals: Renewal[] }>("/api/contracts/renewals?days=90")).renewals);
    } catch (e) {
      setError(errText(e, "Could not load renewals"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const months = useMemo(() => {
    const groups = new Map<string, Renewal[]>();
    for (const r of rows ?? []) {
      const key = (r.end_date ?? "").slice(0, 7);
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    return [...groups.entries()];
  }, [rows]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!rows) return <Loading label="Loading renewals…" />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Contracts in force that end in the next 90 days.</p>
        <Tabs id="ctr-ren-view" label="Renewals view" value={view} onChange={setView} tabs={[{ id: "list", label: "List" }, { id: "calendar", label: "By month" }]} />
      </div>
      <TabPanel id="ctr-ren-view" value={view}>
        {rows.length === 0 ? (
          <Empty icon={<CalendarClock className="h-5 w-5" aria-hidden />} title="No renewals coming up" text="Nothing ends in the next 90 days." />
        ) : view === "list" ? (
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {rows.map((r) => <RenewalRow key={r.id} r={r} onOpen={() => setOpenId(r.id)} />)}
          </ul>
        ) : (
          <div className="grid gap-3 md:grid-cols-3">
            {months.map(([month, items]) => (
              <section key={month} aria-labelledby={`ren-${month}`} className="rounded-lg border border-border bg-card p-3">
                <h3 id={`ren-${month}`} className="mb-2 text-sm font-semibold">{new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00Z`))}</h3>
                <ul className="space-y-2">
                  {items.map((r) => (
                    <li key={r.id}>
                      <button type="button" className="w-full rounded-md border border-border p-2 text-start text-sm hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpenId(r.id)}>
                        <span className="block font-medium">{fmtDate(r.end_date)} · {r.number}</span>
                        <span className="block truncate text-xs text-muted-foreground">{r.title} — {r.counterparty_name}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </TabPanel>
      {openId && <ContractDrawer id={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} notify={notify} />}
    </div>
  );
}

function RenewalRow({ r, onOpen }: { r: Renewal; onOpen: () => void }) {
  const noticePassed = r.days_to_notice !== null && r.days_to_notice < 0;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
      <div className="min-w-0">
        <button type="button" className="min-h-11 truncate text-start font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={onOpen}>{r.number} · {r.title}</button>
        <p className="text-xs text-muted-foreground">{r.counterparty_name} · ends {fmtDate(r.end_date)} ({r.days_to_end} days){r.notice_deadline ? ` · notice by ${fmtDate(r.notice_deadline)}` : ""}</p>
      </div>
      <div className="flex items-center gap-2">
        {r.auto_renew ? <Pill tone="info">auto-renews</Pill> : <Pill tone="warning">expires</Pill>}
        {noticePassed && <Pill tone="danger">notice window passed</Pill>}
        <ContractStatusPill status={r.status} />
      </div>
    </li>
  );
}
