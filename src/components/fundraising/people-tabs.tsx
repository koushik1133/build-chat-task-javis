"use client";

import { useCallback, useEffect, useState } from "react";
import { HandCoins, Loader2, Plus, Repeat, Upload, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter, Drawer } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { LoadMore, usePagedList } from "@/components/ui/load-more";
import { useDebouncedValue } from "@/components/ui/hooks";
import { api } from "@/components/finance/shared";
import { fmtDate } from "@/lib/money/format";
import { fmtMinorMoney as fmtMoney } from "@/lib/money/minor";
import { cn } from "@/lib/utils";
import { DONOR_SEGMENTS, PLEDGE_SCHEDULES, SEGMENT_LABEL, type DonorSegment } from "@/lib/fundraising/pure";
import type { DonorDTO } from "@/lib/fundraising/donors";
import type { DonationDTO } from "@/lib/fundraising/store";
import type { RecurringDTO } from "@/lib/fundraising/recurring";
import type { PledgeDTO } from "@/lib/fundraising/pledges";
import type { CampaignDTO } from "@/lib/fundraising/campaigns";
import { ContactPicker, DONATION_TONE, PLEDGE_TONE, RECURRING_TONE, SEGMENT_TONE, label, minorOf, type Notify, type PickedContact } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;
const linkBtn = "inline-flex min-h-11 max-w-full items-center truncate rounded font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0";

/* ───────────────────────────── Donors ───────────────────────────── */

export function DonorsTab({ notify }: { notify: Notify }) {
  const [segment, setSegment] = useState<"all" | DonorSegment>("all");
  const [q, setQ] = useState("");
  const query = useDebouncedValue(q.trim(), 250);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const sp = new URLSearchParams();
      if (segment !== "all") sp.set("segment", segment);
      if (query) sp.set("q", query);
      if (cursor) sp.set("cursor", cursor);
      const r = await api<{ donors: DonorDTO[]; next_cursor: string | null; segments: Record<string, number> }>(`/api/fundraising/donors?${sp}`);
      setCounts(r.segments);
      return { rows: r.donors, next_cursor: r.next_cursor };
    },
    [segment, query]
  );
  const list = usePagedList<DonorDTO>(fetchPage);
  const { reload } = list;
  useEffect(() => {
    void reload();
  }, [reload]);

  async function importLegacy() {
    const ok = await confirmDialog({ title: "Import your earlier donor records?", body: "Donors kept in the Non-profit records list become contacts, with their recorded total kept as earlier giving. Running it again replaces that total, it never adds to it.", confirmLabel: "Import" });
    if (!ok) return;
    setImporting(true);
    try {
      const r = await api<{ imported: number }>("/api/fundraising/donors/import", { method: "POST" });
      notify({ tone: "success", text: `${r.imported} donor${r.imported === 1 ? "" : "s"} imported.` });
      void reload();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Import failed" });
    } finally {
      setImporting(false);
    }
  }

  const tabs = [{ id: "all" as const, label: "All" }, ...DONOR_SEGMENTS.map((s) => ({ id: s, label: `${SEGMENT_LABEL[s]}${counts[s] ? ` (${counts[s]})` : ""}` }))];
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 overflow-x-auto"><Tabs id="fund-seg" label="Donor segment" tabs={tabs} value={segment} onChange={setSegment} /></div>
        <div className="flex items-center gap-2">
          <SearchField value={q} onChange={setQ} label="Search donors" placeholder="Name or email" className="min-w-0 flex-1 lg:w-64 lg:flex-none" />
          <Button data-creates variant="outline" touch onClick={() => void importLegacy()} disabled={importing}>{importing ? spinner : <Upload className="h-4 w-4" aria-hidden />} Import old records</Button>
        </div>
      </div>
      <TabPanel id="fund-seg" value={segment}>
        {list.loading ? <Loading label="Loading donors…" /> : list.error ? <ErrorState message={list.error} onRetry={() => void reload()} /> : list.rows.length === 0 ? (
          <Empty icon={<Users className="h-5 w-5" aria-hidden />} title="No donors here yet" text="Donors appear after their first gift. Segments update with every gift." />
        ) : (
          <>
            <TableScroller label="Donors">
              <table className="w-full min-w-[760px] text-sm">
                <thead className={THEAD}>
                  <tr><th className={TH}>Donor</th><th className={TH}>Segment</th><th className={TH}>Last gift</th><th className={cn(TH, "text-end")}>Gifts (12 mo)</th><th className={cn(TH, "text-end")}>Largest</th><th className={cn(TH, "text-end")}>Lifetime</th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {list.rows.map((d) => (
                    <tr key={d.contact_id} className="hover:bg-secondary/40">
                      <td className="max-w-[16rem] px-3 py-2">
                        <button type="button" className={linkBtn} aria-label={`Open donor ${d.name ?? d.email ?? ""}`} onClick={() => setOpenId(d.contact_id)}>{d.name ?? d.email ?? "Donor"}</button>
                        <p className="truncate text-xs text-muted-foreground">{d.email}</p>
                      </td>
                      <td className="px-3 py-2"><StatusPill status={d.segment} map={SEGMENT_TONE} label={SEGMENT_LABEL[d.segment]} />{d.recurring_active && <Pill tone="info" className="ms-1">Monthly</Pill>}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">{fmtDate(d.last_gift_at)}</td>
                      <td className="px-3 py-2 text-end tabular-nums">{d.gifts_12m}</td>
                      <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(d.largest_minor, d.currency)}</td>
                      <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(d.lifetime_minor, d.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroller>
            <LoadMore hasMore={Boolean(list.cursor)} loading={list.loadingMore} count={list.rows.length} noun="donors" onMore={list.more} />
          </>
        )}
      </TabPanel>
      {openId && <DonorDrawer id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function DonorDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [d, setD] = useState<{ donor: DonorDTO; donations: DonationDTO[]; recurring: RecurringDTO[]; pledges: PledgeDTO[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setD(await api(`/api/fundraising/donors/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  const x = d?.donor;
  return (
    <Drawer labelledBy="fund-donor-title" onClose={onClose} header={<div className="min-w-0"><h2 id="fund-donor-title" className="truncate text-base font-semibold">{x?.name ?? x?.email ?? "Donor"}</h2>{x && <p className="text-xs text-muted-foreground">{SEGMENT_LABEL[x.segment]}{x.rfm ? ` · R${x.rfm.r} F${x.rfm.f} M${x.rfm.m}` : ""}</p>}</div>}>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !d || !x ? <Loading label="Loading donor…" /> : (
        <div className="space-y-5 text-sm">
          <dl className="grid grid-cols-2 gap-3">
            <div><dt className="text-xs text-muted-foreground">Lifetime</dt><dd className="tabular-nums">{fmtMoney(x.lifetime_minor, x.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Of which legacy</dt><dd className="tabular-nums">{fmtMoney(x.legacy_minor, x.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">First gift</dt><dd>{fmtDate(x.first_gift_at)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Last gift</dt><dd>{fmtDate(x.last_gift_at)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Largest</dt><dd className="tabular-nums">{fmtMoney(x.largest_minor, x.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Gifts</dt><dd>{x.gift_count} ({x.gifts_12m} in 12 months)</dd></div>
          </dl>
          <section aria-labelledby="fund-donor-gifts" className="space-y-2">
            <h3 id="fund-donor-gifts" className="text-sm font-semibold">Recent gifts</h3>
            {d.donations.length === 0 ? <p className="text-muted-foreground">No gifts recorded here.</p> : (
              <ul className="divide-y divide-border rounded-md border border-border">
                {d.donations.slice(0, 20).map((g) => (
                  <li key={g.id} className="flex items-center justify-between gap-2 p-2">
                    <span className="min-w-0 truncate">{fmtDate(g.received_at ?? g.created_at)} · {g.campaign_title ?? "General"}</span>
                    <span className="flex items-center gap-2 tabular-nums">{fmtMoney(g.total_minor, g.currency)} <StatusPill status={g.status} map={DONATION_TONE} label={label(g.status)} /></span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {d.recurring.length > 0 && <p>Regular gifts: {d.recurring.map((r) => `${fmtMoney(r.amount_minor, r.currency)} / ${r.interval} (${label(r.status)})`).join(", ")}</p>}
          {d.pledges.length > 0 && <p>Pledges: {d.pledges.map((p) => `${fmtMoney(p.fulfilled_minor, p.currency)} of ${fmtMoney(p.total_minor, p.currency)} (${label(p.status)})`).join(", ")}</p>}
        </div>
      )}
    </Drawer>
  );
}

/* ───────────────────────────── Recurring ───────────────────────────── */

export function RecurringTab({ notify }: { notify: Notify }) {
  const [view, setView] = useState<"all" | "failing">("all");
  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const sp = new URLSearchParams();
      if (view === "failing") sp.set("failing", "true");
      if (cursor) sp.set("cursor", cursor);
      const r = await api<{ recurring: RecurringDTO[]; next_cursor: string | null }>(`/api/fundraising/recurring?${sp}`);
      return { rows: r.recurring, next_cursor: r.next_cursor };
    },
    [view]
  );
  const list = usePagedList<RecurringDTO>(fetchPage);
  const { reload } = list;
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    void reload();
  }, [reload]);

  async function act(g: RecurringDTO, action: "cancel" | "pause" | "resume" | "retry") {
    if (action === "cancel" && !(await confirmDialog({ title: "Stop this regular gift?", body: "No further payments will be taken.", confirmLabel: "Stop gift", tone: "danger" }))) return;
    setBusy(`${g.id}:${action}`);
    try {
      const r = await api<{ recurring: RecurringDTO }>(`/api/fundraising/recurring/${g.id}`, { method: "POST", body: JSON.stringify({ action }) });
      notify({ tone: "success", text: action === "retry" ? (r.recurring.status === "active" ? "Payment collected." : "Payment failed again.") : `Gift ${label(r.recurring.status).toLowerCase()}.` });
      void reload();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Action failed" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <Tabs id="fund-rec" label="Recurring gift view" tabs={[{ id: "all", label: "All regular gifts" }, { id: "failing", label: "Failed payments" }]} value={view} onChange={setView} />
      <TabPanel id="fund-rec" value={view}>
        {list.loading ? <Loading label="Loading regular gifts…" /> : list.error ? <ErrorState message={list.error} onRetry={() => void reload()} /> : list.rows.length === 0 ? (
          <Empty icon={<Repeat className="h-5 w-5" aria-hidden />} title={view === "failing" ? "No failed payments" : "No regular gifts yet"} text={view === "failing" ? "Declined regular gifts are retried on day 1, 3 and 7 and listed here." : "Donors who choose monthly or yearly giving appear here."} />
        ) : (
          <>
            <TableScroller label="Regular gifts">
              <table className="w-full min-w-[820px] text-sm">
                <thead className={THEAD}>
                  <tr><th className={TH}>Donor</th><th className={TH}>Campaign</th><th className={TH}>Status</th><th className={TH}>Next charge</th><th className={cn(TH, "text-end")}>Amount</th><th className={TH}><span className="sr-only">Actions</span></th></tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {list.rows.map((g) => (
                    <tr key={g.id} className="hover:bg-secondary/40">
                      <td className="max-w-[16rem] px-3 py-2"><p className="truncate font-medium">{g.donor_name}</p><p className="truncate text-xs text-muted-foreground">{g.donor_email}</p></td>
                      <td className="max-w-[12rem] truncate px-3 py-2">{g.campaign_title ?? "—"}</td>
                      <td className="px-3 py-2">
                        <StatusPill status={g.status} map={RECURRING_TONE} label={label(g.status)} />
                        {g.failed_attempts > 0 && <p className="text-xs text-muted-foreground">{g.failed_attempts} failed · {g.last_error ?? "declined"}</p>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">{fmtDate(g.next_charge_at)}</td>
                      <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(g.amount_minor, g.currency)} / {g.interval}</td>
                      <td className="px-3 py-2">
                        <div className="flex justify-end gap-1">
                          {g.status === "past_due" && <Button size="sm" variant="outline" touch onClick={() => void act(g, "retry")} disabled={busy !== null}>{busy === `${g.id}:retry` && spinner} Retry now</Button>}
                          {(g.status === "active" || g.status === "past_due") && <Button size="sm" variant="outline" touch onClick={() => void act(g, "pause")} disabled={busy !== null}>Pause</Button>}
                          {g.status === "paused" && <Button size="sm" variant="outline" touch onClick={() => void act(g, "resume")} disabled={busy !== null}>Resume</Button>}
                          {(g.status === "active" || g.status === "past_due" || g.status === "paused") && <Button size="sm" variant="outline" touch onClick={() => void act(g, "cancel")} disabled={busy !== null}>Stop</Button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroller>
            <LoadMore hasMore={Boolean(list.cursor)} loading={list.loadingMore} count={list.rows.length} noun="gifts" onMore={list.more} />
          </>
        )}
      </TabPanel>
    </div>
  );
}

/* ───────────────────────────── Pledges ───────────────────────────── */

export function PledgesTab({ notify }: { notify: Notify }) {
  const [rows, setRows] = useState<PledgeDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await api<{ pledges: PledgeDTO[] }>("/api/fundraising/pledges?limit=200")).pledges);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load pledges");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function cancel(p: PledgeDTO) {
    if (!(await confirmDialog({ title: "Cancel this pledge?", body: "Reminders stop. Gifts already made are kept.", confirmLabel: "Cancel pledge", tone: "danger" }))) return;
    try {
      await api(`/api/fundraising/pledges/${p.id}`, { method: "POST", body: JSON.stringify({ action: "cancel" }) });
      void load();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Could not cancel" });
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!rows) return <Loading label="Loading pledges…" />;
  return (
    <div className="space-y-4">
      <div className="flex justify-end"><Button touch onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden /> New pledge</Button></div>
      {rows.length === 0 ? <Empty icon={<HandCoins className="h-5 w-5" aria-hidden />} title="No pledges" text="Record a promise to give over time; linked gifts fulfil it and donors get a reminder before each instalment." /> : (
        <TableScroller label="Pledges">
          <table className="w-full min-w-[760px] text-sm">
            <thead className={THEAD}>
              <tr><th className={TH}>Donor</th><th className={TH}>Schedule</th><th className={TH}>Status</th><th className={TH}>Next due</th><th className={cn(TH, "text-end")}>Fulfilled</th><th className={TH}><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((p) => (
                <tr key={p.id}>
                  <td className="max-w-[16rem] px-3 py-2"><p className="truncate font-medium">{p.contact_name ?? "Donor"}</p><p className="truncate text-xs text-muted-foreground">{p.contact_email}</p></td>
                  <td className="px-3 py-2">{label(p.schedule)}{p.installments > 1 ? ` × ${p.installments}` : ""}</td>
                  <td className="px-3 py-2"><StatusPill status={p.status} map={PLEDGE_TONE} label={label(p.status)} /></td>
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">{fmtDate(p.next_due_at)}</td>
                  <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(p.fulfilled_minor, p.currency)} / {fmtMoney(p.total_minor, p.currency)}</td>
                  <td className="px-3 py-2 text-end">{(p.status === "open" || p.status === "overdue") && <Button size="sm" variant="outline" touch onClick={() => void cancel(p)}>Cancel</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
      {adding && <PledgeDialog onClose={() => setAdding(false)} onSaved={() => { setAdding(false); notify({ tone: "success", text: "Pledge recorded." }); void load(); }} />}
    </div>
  );
}

function PledgeDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [contact, setContact] = useState<PickedContact | null>(null);
  const [campaigns, setCampaigns] = useState<CampaignDTO[]>([]);
  const [campaignId, setCampaignId] = useState("");
  const [total, setTotal] = useState("");
  const [currency, setCurrency] = useState(workspaceCurrency);
  const [schedule, setSchedule] = useState<string>("monthly");
  const [count, setCount] = useState("12");
  const [start, setStart] = useState(new Date().toISOString().slice(0, 10));
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ campaigns: CampaignDTO[] }>("/api/fundraising/campaigns?limit=100").then((r) => setCampaigns(r.campaigns)).catch(() => undefined);
  }, []);
  const campaign = campaigns.find((c) => c.id === campaignId);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!contact) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/fundraising/pledges", { method: "POST", body: JSON.stringify({ contact_id: contact.id, campaign_id: campaignId || null, total_minor: minorOf(total, campaign?.currency ?? currency), currency: (campaign?.currency ?? currency).toUpperCase(), schedule, installments: schedule === "one_time" ? 1 : Math.max(1, Number(count) || 1), start_date: new Date(`${start}T12:00:00Z`).toISOString(), notes: notes.trim() || null }) });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="New pledge" description="A promise to give. Record each instalment as a gift linked to the pledge." onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Donor" required id="fund-pledge-donor"><ContactPicker id="fund-pledge-donor" value={contact} onChange={setContact} /></Field>
        <Field label="Campaign">
          <Select value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            <option value="">No campaign</option>
            {campaigns.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Total pledged" required><Input inputMode="decimal" value={total} onChange={(e) => setTotal(e.target.value)} required /></Field>
          <Field label="Currency"><Input value={campaign?.currency ?? currency} onChange={(e) => setCurrency(e.target.value)} disabled={Boolean(campaign)} maxLength={3} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Schedule">
            <Select value={schedule} onChange={(e) => setSchedule(e.target.value)}>
              {PLEDGE_SCHEDULES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
            </Select>
          </Field>
          <Field label="Instalments"><Input type="number" min={1} max={120} value={schedule === "one_time" ? "1" : count} onChange={(e) => setCount(e.target.value)} disabled={schedule === "one_time"} /></Field>
          <Field label="First due"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        </div>
        <Field label="Notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} /></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !contact || minorOf(total, campaign?.currency ?? currency) <= 0}>{busy && spinner} Save pledge</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
