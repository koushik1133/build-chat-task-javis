"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { BookOpenCheck, Download, Landmark, Loader2, Lock, Plus, RefreshCw, Trash2, Unlock, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, type Tone } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { PageContainer } from "@/components/page-container";
import { BankFeeds } from "@/components/books/bank-feeds";
import { api, fromMinor, toMinor, todayLocalISODate } from "@/components/finance/shared";
import { fmtMoney } from "@/lib/money/format";
import { cn } from "@/lib/utils";
import { ACCOUNT_SUBTYPES, ACCOUNT_TYPES, type JournalEntry, type LedgerAccount, type LedgerSettings } from "@/lib/ledger/types";
import type { BalanceSheet, CashFlow, MatchSuggestion, ProfitAndLoss, TieOutRow, TrialBalance } from "@/lib/ledger/pure";

/**
 * Books: the built-in double-entry general ledger. Tabs: Overview, Journal,
 * Accounts, Reports, Bank, Periods. Off by default; the empty state turns it
 * on and runs the backfill in bounded steps with progress.
 */

type Tab = "overview" | "journal" | "accounts" | "reports" | "bank" | "periods";
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: "overview", label: "Overview" }, { id: "journal", label: "Journal" }, { id: "accounts", label: "Accounts" },
  { id: "reports", label: "Reports" }, { id: "bank", label: "Bank" }, { id: "periods", label: "Periods" },
];
type Notice = { tone: "success" | "error"; text: string };
type Notify = (n: Notice) => void;
type Account = LedgerAccount & { balance_minor: number };

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const monthStart = (ymd: string) => `${ymd.slice(0, 7)}-01`;
const STATUS_TONE: Record<string, Tone> = { draft: "warning", posted: "success", reversed: "neutral", unmatched: "warning", matched: "success", excluded: "neutral", open: "info", closed: "neutral" };
/** Credit-normal accounts read as positive balances. */
const shown = (a: Pick<Account, "type" | "balance_minor">) => (a.type === "asset" || a.type === "expense" ? a.balance_minor : -a.balance_minor);

export default function BooksPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Books"><Loading label="Loading books…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = TABS.some((t) => t.id === raw) ? (raw as Tab) : "overview";
  const [notice, setNotice] = useState<Notice | null>(null);
  const [settings, setSettings] = useState<LedgerSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ settings: LedgerSettings }>("/api/ledger/settings/enable");
      setSettings(r.settings);
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const setTab = (t: Tab) => router.replace(t === "overview" ? "/books" : `/books?tab=${t}`);

  return (
    <PageContainer wide title="Books" description="Double-entry bookkeeping built from your invoices, payments, expenses, bills and stock: statements, bank reconciliation and period close." icon={<BookOpenCheck className="h-5 w-5" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      {error ? <ErrorState message={error} onRetry={load} /> : !settings ? <Loading label="Loading books…" /> : !settings.enabled ? (
        <Onboarding settings={settings} onDone={(s) => { setSettings(s); setNotice({ tone: "success", text: "Bookkeeping is on. New activity is posted automatically." }); }} notify={setNotice} />
      ) : (
        <>
          <Tabs id="books-tabs" label="Books" value={tab} onChange={setTab} className="mb-4 w-full overflow-x-auto sm:w-fit" tabs={TABS} />
          {TABS.map((t) => (
            <TabPanel key={t.id} id="books-tabs" value={t.id} className={cn(tab !== t.id && "hidden")}>
              {tab === t.id && t.id === "overview" && <OverviewTab currency={settings.base_currency} />}
              {tab === t.id && t.id === "journal" && <JournalTab currency={settings.base_currency} notify={setNotice} />}
              {tab === t.id && t.id === "accounts" && <AccountsTab currency={settings.base_currency} notify={setNotice} />}
              {tab === t.id && t.id === "reports" && <ReportsTab />}
              {tab === t.id && t.id === "bank" && <BankTab currency={settings.base_currency} notify={setNotice} />}
              {tab === t.id && t.id === "periods" && <PeriodsTab notify={setNotice} />}
            </TabPanel>
          ))}
        </>
      )}
    </PageContainer>
  );
}

/* ─── onboarding ───────────────────────────────────────────────────────── */

function Onboarding({ settings, onDone, notify }: { settings: LedgerSettings; onDone: (s: LedgerSettings) => void; notify: Notify }) {
  const [currency, setCurrency] = useState(settings.base_currency);
  const [from, setFrom] = useState(`${new Date().getFullYear()}-01-01`);
  const [backfill, setBackfill] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ phase: string | null; posted: number; scanned: number } | null>(null);

  async function enable() {
    setBusy(true);
    try {
      const r = await api<{ settings: LedgerSettings }>("/api/ledger/settings/enable", { method: "POST", body: JSON.stringify({ enabled: true, base_currency: currency, start_date: backfill ? from : todayLocalISODate() }) });
      if (backfill) {
        let cursor: string | null = null;
        let posted = 0;
        let scanned = 0;
        for (let i = 0; i < 400; i++) {
          const res: { result: { done: boolean; cursor: string | null; posted: number; scanned: number; phase: string | null } } = await api("/api/ledger/backfill", { method: "POST", body: JSON.stringify({ from, cursor, limit: 100 }) });
          posted += res.result.posted;
          scanned += res.result.scanned;
          setProgress({ phase: res.result.phase, posted, scanned });
          if (res.result.done) break;
          cursor = res.result.cursor;
        }
      }
      onDone(r.settings);
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl rounded-xl border border-border bg-card p-5">
      <Empty className="border-0 py-4" icon={<BookOpenCheck className="h-6 w-6" aria-hidden />} title="Turn on bookkeeping" text="KernelHub keeps a full general ledger from the activity you already record. You get a profit and loss, balance sheet, cash flow and bank reconciliation without a separate accounting app." />
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Base currency" hint="Reports are in this currency. It cannot change once entries exist.">
          <Input value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        </Field>
        <Field label="Bring in history from" hint="Existing invoices, payments, expenses and bills on or after this date.">
          <Input type="date" value={from} disabled={!backfill} onChange={(e) => setFrom(e.target.value)} />
        </Field>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={backfill} onChange={(e) => setBackfill(e.target.checked)} className="h-4 w-4" />
        Also add what I have already recorded
      </label>
      {progress && (
        <p className="mt-3 text-sm text-muted-foreground" role="status" aria-live="polite">
          Adding your history: {progress.scanned} records read, {progress.posted} entries added{progress.phase ? ` (now: ${progress.phase.replace(/_/g, " ")})` : " (done)"}
        </p>
      )}
      <div className="mt-4 flex justify-end">
        <Button touch onClick={enable} disabled={busy || !/^[A-Z]{3}$/.test(currency)}>{busy ? spinner : null} Turn on bookkeeping</Button>
      </div>
    </div>
  );
}

/* ─── overview ─────────────────────────────────────────────────────────── */

function Sparkline({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return null;
  const max = Math.max(...values.map(Math.abs), 1);
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * 100},${20 - (v / max) * 18}`).join(" ");
  return (
    <svg viewBox="0 0 100 40" className="h-10 w-full" role="img" aria-label={label} preserveAspectRatio="none">
      <line x1="0" y1="20" x2="100" y2="20" className="stroke-border" strokeWidth="0.5" />
      <polyline points={pts} fill="none" className="stroke-primary" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Stat({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
      {children}
    </div>
  );
}

function OverviewTab({ currency }: { currency: string }) {
  const [data, setData] = useState<{ accounts: Account[]; months: Array<{ key: string; net: number }>; tie: { ok: boolean; rows: TieOutRow[] } } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const today = todayLocalISODate();
      const months: string[] = [];
      const d = new Date(`${monthStart(today)}T00:00:00Z`);
      for (let i = 5; i >= 0; i--) {
        const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1));
        months.push(m.toISOString().slice(0, 10));
      }
      const [acc, tie, ...pnls] = await Promise.all([
        api<{ accounts: Account[] }>("/api/ledger/accounts"),
        api<{ report: { ok: boolean; rows: TieOutRow[] } }>(`/api/ledger/reports/tie-out?from=${monthStart(today)}&to=${today}`),
        ...months.map((m) => {
          const e = new Date(`${m}T00:00:00Z`);
          const end = new Date(Date.UTC(e.getUTCFullYear(), e.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
          return api<{ report: ProfitAndLoss }>(`/api/ledger/reports/pnl?from=${m}&to=${end}`);
        }),
      ]);
      setData({ accounts: acc.accounts, months: months.map((k, i) => ({ key: k.slice(0, 7), net: pnls[i].report.totals.net_profit })), tie: tie.report });
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <Loading label="Loading overview…" />;
  const sum = (pred: (a: Account) => boolean) => data.accounts.filter(pred).reduce((s, a) => s + shown(a), 0);
  const cash = sum((a) => a.subtype === "bank");
  const ar = sum((a) => a.subtype === "receivable");
  const ap = sum((a) => a.subtype === "payable");
  const last = data.months[data.months.length - 1];
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={`Net profit ${last?.key ?? ""}`} value={fmtMoney(last?.net ?? 0, currency)}>
          <Sparkline values={data.months.map((m) => m.net)} label={`Net profit for the last six months: ${data.months.map((m) => `${m.key} ${fmtMoney(m.net, currency)}`).join(", ")}`} />
        </Stat>
        <Stat label="Cash (bank and clearing)" value={fmtMoney(cash, currency)} />
        <Stat label="Customers owe you" value={fmtMoney(ar, currency)} />
        <Stat label="You owe suppliers" value={fmtMoney(ap, currency)} />
      </div>
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="text-sm font-semibold">Books against your invoices and bills</h2>
          <Pill tone={data.tie.ok ? "success" : "warning"}>{data.tie.ok ? "They match" : "They differ"}</Pill>
        </div>
        {data.tie.rows.length === 0 ? <p className="text-sm text-muted-foreground">Nothing open yet.</p> : (
          <TableScroller label="Books against documents">
            <table className="w-full text-sm">
              <thead className={THEAD}><tr><th className={TH}>Check</th><th className={TH}>Currency</th><th className={cn(TH, "text-right")}>In the books</th><th className={cn(TH, "text-right")}>On the documents</th><th className={cn(TH, "text-right")}>Difference</th></tr></thead>
              <tbody>
                {data.tie.rows.map((r) => (
                  <tr key={`${r.check}-${r.currency}`} className="border-t border-border">
                    <td className="px-3 py-2 capitalize">{r.check}</td><td className="px-3 py-2">{r.currency}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(r.ledger_minor, r.currency)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(r.subledger_minor, r.currency)}</td>
                    <td className={cn("px-3 py-2 text-right tabular-nums", !r.ok && "text-amber-600 dark:text-amber-300")}>{fmtMoney(r.variance_minor, r.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
        )}
      </div>
    </div>
  );
}

/* ─── journal ──────────────────────────────────────────────────────────── */

function useAccounts() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const reload = useCallback(async () => {
    const r = await api<{ accounts: Account[] }>("/api/ledger/accounts");
    setAccounts(r.accounts);
  }, []);
  useEffect(() => { void reload().catch(() => undefined); }, [reload]);
  return { accounts, reload };
}

function JournalTab({ currency, notify }: { currency: string; notify: Notify }) {
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState<JournalEntry | "new" | null>(null);
  const [open, setOpen] = useState<JournalEntry | null>(null);
  const { accounts } = useAccounts();

  const load = useCallback(async (before?: string | null) => {
    setError(null);
    try {
      const qs = new URLSearchParams({ limit: "50" });
      if (status) qs.set("status", status);
      if (before) qs.set("before", before);
      const r = await api<{ entries: JournalEntry[]; next_cursor: string | null }>(`/api/ledger/journal?${qs}`);
      setEntries((prev) => (before && prev ? [...prev, ...r.entries] : r.entries));
      setNext(r.next_cursor);
    } catch (e) {
      setError(errText(e));
    }
  }, [status]);
  useEffect(() => { void load(); }, [load]);

  async function view(id: string) {
    try {
      const r = await api<{ entry: JournalEntry }>(`/api/ledger/journal/${id}`);
      setOpen(r.entry);
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  async function act(id: string, action: "post" | "reverse" | "delete") {
    if (action !== "post" && !(await confirmDialog({ title: action === "delete" ? "Delete draft?" : "Reverse entry?", body: action === "delete" ? "The draft is removed." : "A mirror entry is posted today; the original stays for the audit trail.", confirmLabel: action === "delete" ? "Delete" : "Reverse", tone: action === "delete" ? "danger" : "default" }))) return;
    try {
      if (action === "delete") await api(`/api/ledger/journal/${id}`, { method: "DELETE" });
      else await api(`/api/ledger/journal/${id}/${action}`, { method: "POST", body: "{}" });
      notify({ tone: "success", text: action === "post" ? "Entry posted." : action === "reverse" ? "Entry reversed." : "Draft deleted." });
      setOpen(null);
      await load();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Status" className="w-40">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option><option value="draft">Draft</option><option value="posted">Posted</option><option value="reversed">Reversed</option>
          </Select>
        </Field>
        <Button touch variant="outline" onClick={() => load()} aria-label="Refresh journal"><RefreshCw className="h-4 w-4" aria-hidden /></Button>
        <Button touch className="ml-auto" onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> Manual entry</Button>
      </div>
      {error ? <ErrorState message={error} onRetry={() => load()} /> : !entries ? <Loading label="Loading journal…" /> : entries.length === 0 ? (
        <Empty title="No journal entries yet" text="Entries appear here as invoices are sent, payments land and expenses are recorded." />
      ) : (
        <TableScroller label="Journal entries">
          <table className="w-full text-sm">
            <thead className={THEAD}><tr><th className={TH}>#</th><th className={TH}>Date</th><th className={TH}>Memo</th><th className={TH}>Source</th><th className={TH}>Status</th><th className={cn(TH, "text-right")}>Amount</th></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id} className="border-t border-border">
                  <td className="px-3 py-2"><button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => view(e.id)}>#{e.number}</button></td>
                  <td className="whitespace-nowrap px-3 py-2">{e.entry_date}</td>
                  <td className="max-w-xs truncate px-3 py-2" title={e.memo ?? ""}>{e.memo ?? "—"}</td>
                  <td className="px-3 py-2 text-muted-foreground">{e.source_kind.replace(/_/g, " ")}</td>
                  <td className="px-3 py-2"><Pill tone={STATUS_TONE[e.status] ?? "neutral"}>{e.status}</Pill></td>
                  <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(e.total_minor ?? 0, e.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
      {next && <div className="flex justify-center"><Button variant="outline" touch onClick={() => load(next)}>Load more</Button></div>}
      {open && (
        <Dialog title={`Entry #${open.number}`} description={`${open.entry_date} · ${open.source_kind.replace(/_/g, " ")} · ${open.status}`} onClose={() => setOpen(null)} size="lg">
          {open.memo && <p className="mb-3 text-sm">{open.memo}</p>}
          <TableScroller label="Entry lines">
            <table className="w-full text-sm">
              <thead className={THEAD}><tr><th className={TH}>Account</th><th className={TH}>Memo</th><th className={cn(TH, "text-right")}>Debit</th><th className={cn(TH, "text-right")}>Credit</th></tr></thead>
              <tbody>
                {(open.lines ?? []).map((l) => (
                  <tr key={l.id} className="border-t border-border">
                    <td className="px-3 py-2">{l.account_code} {l.account_name}</td>
                    <td className="px-3 py-2 text-muted-foreground">{l.memo ?? ""}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{l.debit_minor ? fmtMoney(l.debit_minor, l.currency) : l.base_debit_minor ? `${fmtMoney(l.base_debit_minor, currency)} (base)` : ""}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{l.credit_minor ? fmtMoney(l.credit_minor, l.currency) : l.base_credit_minor ? `${fmtMoney(l.base_credit_minor, currency)} (base)` : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
          <DialogFooter>
            {open.status === "draft" && <Button variant="outline" touch onClick={() => { setEditing(open); setOpen(null); }}>Edit</Button>}
            {open.status === "draft" && <Button variant="destructive" touch onClick={() => act(open.id, "delete")}><Trash2 className="h-4 w-4" aria-hidden /> Delete</Button>}
            {open.status === "draft" && <Button touch onClick={() => act(open.id, "post")}>Post</Button>}
            {open.status === "posted" && open.source_kind !== "reversal" && <Button variant="outline" touch onClick={() => act(open.id, "reverse")}>Reverse</Button>}
          </DialogFooter>
        </Dialog>
      )}
      {editing && <EntryDialog entry={editing === "new" ? null : editing} accounts={accounts} currency={currency} onClose={() => setEditing(null)} onSaved={async (msg) => { setEditing(null); notify({ tone: "success", text: msg }); await load(); }} notify={notify} />}
    </div>
  );
}

interface DraftLine { key: number; account_id: string; debit: string; credit: string; memo: string }

function EntryDialog({ entry, accounts, currency, onClose, onSaved, notify }: { entry: JournalEntry | null; accounts: Account[]; currency: string; onClose: () => void; onSaved: (msg: string) => void; notify: Notify }) {
  const [date, setDate] = useState(entry?.entry_date ?? todayLocalISODate());
  const [memo, setMemo] = useState(entry?.memo ?? "");
  const [lines, setLines] = useState<DraftLine[]>(() =>
    entry?.lines?.length
      ? entry.lines.map((l, i) => ({ key: i, account_id: l.account_id, debit: l.debit_minor ? fromMinor(l.debit_minor, currency) : "", credit: l.credit_minor ? fromMinor(l.credit_minor, currency) : "", memo: l.memo ?? "" }))
      : [{ key: 0, account_id: "", debit: "", credit: "", memo: "" }, { key: 1, account_id: "", debit: "", credit: "", memo: "" }]
  );
  const [busy, setBusy] = useState(false);
  const debit = lines.reduce((s, l) => s + toMinor(l.debit, currency), 0);
  const credit = lines.reduce((s, l) => s + toMinor(l.credit, currency), 0);
  const balanced = debit === credit && debit > 0 && lines.every((l) => l.account_id || (!l.debit && !l.credit));
  const set = (key: number, patch: Partial<DraftLine>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  async function save(post: boolean) {
    setBusy(true);
    try {
      const body = JSON.stringify({
        entry_date: date, memo: memo || null, post,
        lines: lines.filter((l) => l.account_id && (l.debit || l.credit)).map((l) => ({ account_id: l.account_id, debit_minor: toMinor(l.debit, currency), credit_minor: toMinor(l.credit, currency), memo: l.memo || null })),
      });
      if (entry) await api(`/api/ledger/journal/${entry.id}`, { method: "PATCH", body });
      else await api("/api/ledger/journal", { method: "POST", body });
      onSaved(post ? "Entry posted." : "Draft saved.");
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={entry ? `Edit draft #${entry.number}` : "Manual journal entry"} description={`Amounts in ${currency}. Debits must equal credits.`} onClose={onClose} size="xl">
      <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
        <Field label="Date" required><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Memo"><Input value={memo} maxLength={1000} onChange={(e) => setMemo(e.target.value)} /></Field>
      </div>
      <div className="mt-3 space-y-2">
        {lines.map((l, i) => (
          <div key={l.key} className="grid grid-cols-2 gap-2 rounded-lg border border-border p-2 sm:grid-cols-[1fr_7rem_7rem_1fr_auto] sm:border-0 sm:p-0">
            <Select aria-label={`Line ${i + 1} account`} className="col-span-2 sm:col-span-1" value={l.account_id} onChange={(e) => set(l.key, { account_id: e.target.value })}>
              <option value="">Account…</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
            </Select>
            <Input aria-label={`Line ${i + 1} debit`} inputMode="decimal" placeholder="Debit" value={l.debit} onChange={(e) => set(l.key, { debit: e.target.value, credit: e.target.value ? "" : l.credit })} />
            <Input aria-label={`Line ${i + 1} credit`} inputMode="decimal" placeholder="Credit" value={l.credit} onChange={(e) => set(l.key, { credit: e.target.value, debit: e.target.value ? "" : l.debit })} />
            <Input aria-label={`Line ${i + 1} memo`} placeholder="Line memo" value={l.memo} onChange={(e) => set(l.key, { memo: e.target.value })} />
            <Button variant="ghost" size="icon" touch aria-label={`Remove line ${i + 1}`} disabled={lines.length <= 2} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}><Trash2 className="h-4 w-4" aria-hidden /></Button>
          </div>
        ))}
        <Button variant="outline" size="sm" touch onClick={() => setLines((ls) => [...ls, { key: Math.max(...ls.map((x) => x.key)) + 1, account_id: "", debit: "", credit: "", memo: "" }])}><Plus className="h-4 w-4" aria-hidden /> Add line</Button>
      </div>
      <DialogFooter start={<span role="status" aria-live="polite" className={cn("tabular-nums", !balanced && "text-amber-600 dark:text-amber-300")}>Debits {fmtMoney(debit, currency)} · Credits {fmtMoney(credit, currency)}{debit !== credit ? ` · off by ${fmtMoney(Math.abs(debit - credit), currency)}` : ""}</span>}>
        <Button variant="outline" touch onClick={() => save(false)} disabled={busy || lines.every((l) => !l.account_id)}>Save draft</Button>
        <Button touch onClick={() => save(true)} disabled={busy || !balanced}>{busy ? spinner : null} Post</Button>
      </DialogFooter>
    </Dialog>
  );
}

/* ─── accounts ─────────────────────────────────────────────────────────── */

function AccountsTab({ currency, notify }: { currency: string; notify: Notify }) {
  const [accounts, setAccounts] = useState<Account[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    try {
      setAccounts((await api<{ accounts: Account[] }>("/api/ledger/accounts")).accounts);
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  async function archive(a: Account) {
    if (!(await confirmDialog({ title: `Archive ${a.code} ${a.name}?`, body: "Archived accounts cannot receive new postings. Only zero-balance accounts can be archived.", confirmLabel: "Archive" }))) return;
    try {
      await api(`/api/ledger/accounts/${a.id}`, { method: "PATCH", body: JSON.stringify({ archived: true }) });
      notify({ tone: "success", text: "Account archived." });
      await load();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!accounts) return <Loading label="Loading accounts…" />;
  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button touch onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden /> Add account</Button></div>
      {ACCOUNT_TYPES.map((type) => {
        const rows = accounts.filter((a) => a.type === type);
        if (rows.length === 0) return null;
        return (
          <section key={type} className="rounded-xl border border-border bg-card">
            <h2 className="border-b border-border px-3 py-2 text-sm font-semibold capitalize">{type === "income" ? "Income" : type === "expense" ? "Expenses" : `${type}s`}</h2>
            <TableScroller label={`${type} accounts`}>
              <table className="w-full text-sm">
                <thead className={THEAD}><tr><th className={TH}>Code</th><th className={TH}>Name</th><th className={TH}>Subtype</th><th className={cn(TH, "text-right")}>Balance</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
                <tbody>
                  {rows.map((a) => (
                    <tr key={a.id} className="border-t border-border">
                      <td className="px-3 py-2 font-mono text-xs">{a.code}</td>
                      <td className="px-3 py-2">{a.name} {a.is_system && <Pill tone="neutral" className="ml-1">system</Pill>}</td>
                      <td className="px-3 py-2 text-muted-foreground">{a.subtype.replace(/_/g, " ")}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{fmtMoney(shown(a), currency)}</td>
                      <td className="px-3 py-2 text-right">{!a.is_system && a.balance_minor === 0 && <Button variant="ghost" size="sm" touch onClick={() => archive(a)} aria-label={`Archive ${a.code} ${a.name}`}>Archive</Button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroller>
          </section>
        );
      })}
      {adding && <AccountDialog onClose={() => setAdding(false)} onSaved={async () => { setAdding(false); notify({ tone: "success", text: "Account added." }); await load(); }} notify={notify} />}
    </div>
  );
}

function AccountDialog({ onClose, onSaved, notify }: { onClose: () => void; onSaved: () => void; notify: Notify }) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [type, setType] = useState<string>("expense");
  const [subtype, setSubtype] = useState<string>("other");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await api("/api/ledger/accounts", { method: "POST", body: JSON.stringify({ code, name, type, subtype }) });
      onSaved();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Add account" onClose={onClose}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Code" required><Input value={code} maxLength={20} onChange={(e) => setCode(e.target.value)} /></Field>
        <Field label="Name" required><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Type"><Select value={type} onChange={(e) => setType(e.target.value)}>{ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</Select></Field>
        <Field label="Subtype"><Select value={subtype} onChange={(e) => setSubtype(e.target.value)}>{ACCOUNT_SUBTYPES.map((t) => <option key={t} value={t}>{t.replace(/_/g, " ")}</option>)}</Select></Field>
      </div>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button touch onClick={save} disabled={busy || !code.trim() || !name.trim()}>{busy ? spinner : null} Add</Button>
      </DialogFooter>
    </Dialog>
  );
}

/* ─── reports ──────────────────────────────────────────────────────────── */

type ReportKind = "pnl" | "balance-sheet" | "trial-balance" | "cash-flow";
const REPORTS: ReadonlyArray<{ id: ReportKind; label: string; range: boolean }> = [
  { id: "pnl", label: "Profit and loss", range: true }, { id: "balance-sheet", label: "Balance sheet", range: false },
  { id: "trial-balance", label: "Trial balance", range: false }, { id: "cash-flow", label: "Cash flow", range: true },
];
type AnyReport = (ProfitAndLoss | BalanceSheet | TrialBalance | CashFlow) & { currency: string };

function ReportsTab() {
  const today = todayLocalISODate();
  const [kind, setKind] = useState<ReportKind>("pnl");
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [report, setReport] = useState<AnyReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const def = REPORTS.find((r) => r.id === kind) ?? REPORTS[0];
  const qs = useMemo(() => (def.range ? `from=${from}&to=${to}` : `as_of=${to}`), [def.range, from, to]);
  const load = useCallback(async () => {
    setError(null);
    setLoading(true);
    try {
      setReport((await api<{ report: AnyReport }>(`/api/ledger/reports/${kind}?${qs}`)).report);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, [kind, qs]);
  useEffect(() => { void load(); }, [load]);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Report" className="w-48"><Select value={kind} onChange={(e) => { setReport(null); setKind(e.target.value as ReportKind); }}>{REPORTS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</Select></Field>
        {def.range && <Field label="From" className="w-40"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>}
        <Field label={def.range ? "To" : "As of"} className="w-40"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <div className="flex gap-2 sm:ml-auto">
          <Button variant="outline" touch asChild><a href={`/api/ledger/reports/${kind}?${qs}&format=csv`}><Download className="h-4 w-4" aria-hidden /> CSV</a></Button>
          <Button variant="outline" touch asChild><a href={`/api/ledger/reports/${kind}?${qs}&format=pdf`}><Download className="h-4 w-4" aria-hidden /> PDF</a></Button>
        </div>
      </div>
      {error ? <ErrorState message={error} onRetry={load} /> : !report || loading ? <Loading label="Building report…" /> : <ReportView kind={kind} report={report} />}
    </div>
  );
}

function Row({ name, cells, strong, currency }: { name: string; cells: Array<number | null>; strong?: boolean; currency: string }) {
  return (
    <tr className={cn("border-t border-border", strong && "font-semibold")}>
      <td className="px-3 py-2">{name}</td>
      {cells.map((c, i) => <td key={i} className="px-3 py-2 text-right tabular-nums">{c === null ? "—" : fmtMoney(c, currency)}</td>)}
    </tr>
  );
}

function ReportView({ kind, report }: { kind: ReportKind; report: AnyReport }) {
  const cur = report.currency;
  if (kind === "pnl") {
    const r = report as ProfitAndLoss & { currency: string };
    const hasBudget = Boolean(r.budget);
    const cells = (a: number, p: number, b: number | null) => (hasBudget ? [a, p, b] : [a, p]);
    const section = (title: string, ls: ProfitAndLoss["income"]) => ls.map((l) => <Row key={`${title}-${l.account_id}`} name={`${l.code} ${l.name}`} cells={cells(l.amount_minor, l.previous_minor, l.budget_minor)} currency={cur} />);
    return (
      <TableScroller label="Profit and loss">
        <table className="w-full text-sm">
          <thead className={THEAD}><tr><th className={TH}>Account</th><th className={cn(TH, "text-right")}>This period</th><th className={cn(TH, "text-right")}>Previous</th>{hasBudget && <th className={cn(TH, "text-right")}>Budget</th>}</tr></thead>
          <tbody>
            {section("income", r.income)}
            <Row name="Total income" strong cells={cells(r.totals.income, r.previous.income, r.budget?.income ?? null)} currency={cur} />
            {section("cogs", r.cogs)}
            <Row name="Gross profit" strong cells={cells(r.totals.gross_profit, r.previous.gross_profit, r.budget?.gross_profit ?? null)} currency={cur} />
            {section("expenses", r.expenses)}
            <Row name="Total expenses" strong cells={cells(r.totals.expenses, r.previous.expenses, r.budget?.expenses ?? null)} currency={cur} />
            <Row name="Net profit" strong cells={cells(r.totals.net_profit, r.previous.net_profit, r.budget?.net_profit ?? null)} currency={cur} />
          </tbody>
        </table>
      </TableScroller>
    );
  }
  if (kind === "balance-sheet") {
    const r = report as BalanceSheet & { currency: string };
    const block = (title: string, ls: BalanceSheet["assets"], total: number) => (
      <>
        <tr className="border-t border-border bg-secondary/30"><td className="px-3 py-2 font-medium" colSpan={2}>{title}</td></tr>
        {ls.map((l) => <Row key={`${title}-${l.account_id ?? l.name}`} name={`${l.code} ${l.name}`.trim()} cells={[l.amount_minor]} currency={cur} />)}
        <Row name={`Total ${title.toLowerCase()}`} strong cells={[total]} currency={cur} />
      </>
    );
    return (
      <div className="space-y-2">
        {!r.balanced && <Banner tone="warn">Assets do not equal liabilities plus equity. Check recent manual entries.</Banner>}
        <TableScroller label="Balance sheet">
          <table className="w-full text-sm">
            <tbody>
              {block("Assets", r.assets, r.total_assets)}
              {block("Liabilities", r.liabilities, r.total_liabilities)}
              {block("Equity", r.equity, r.total_equity)}
              <Row name="Liabilities + equity" strong cells={[r.total_liabilities + r.total_equity]} currency={cur} />
            </tbody>
          </table>
        </TableScroller>
      </div>
    );
  }
  if (kind === "trial-balance") {
    const r = report as TrialBalance & { currency: string };
    return (
      <TableScroller label="Trial balance">
        <table className="w-full text-sm">
          <thead className={THEAD}><tr><th className={TH}>Account</th><th className={cn(TH, "text-right")}>Debit</th><th className={cn(TH, "text-right")}>Credit</th></tr></thead>
          <tbody>
            {r.rows.map((x) => <Row key={x.account_id} name={`${x.code} ${x.name}`} cells={[x.balance_debit || null, x.balance_credit || null]} currency={cur} />)}
            <Row name={r.balanced ? "Total (balanced)" : "Total (NOT balanced)"} strong cells={[r.total_debit, r.total_credit]} currency={cur} />
          </tbody>
        </table>
      </TableScroller>
    );
  }
  const r = report as CashFlow & { currency: string };
  const LABEL: Record<string, string> = { customer_receipts: "Receipts from customers", supplier_payments: "Payments to suppliers and expenses", payroll: "Payments to employees", taxes: "Taxes", other_operating: "Other operating" };
  return (
    <TableScroller label="Cash flow">
      <table className="w-full text-sm">
        <tbody>
          <Row name="Opening cash" cells={[r.opening_minor]} currency={cur} />
          {r.operating.map((o) => <Row key={o.category} name={LABEL[o.category] ?? o.category} cells={[o.amount_minor]} currency={cur} />)}
          <Row name="Net cash from operating activities" strong cells={[r.operating_minor]} currency={cur} />
          <Row name="Investing activities" cells={[r.investing_minor]} currency={cur} />
          <Row name="Financing activities" cells={[r.financing_minor]} currency={cur} />
          <Row name="Closing cash" strong cells={[r.closing_minor]} currency={cur} />
        </tbody>
      </table>
    </TableScroller>
  );
}

/* ─── bank ─────────────────────────────────────────────────────────────── */

interface Statement { id: string; account_id: string; filename: string | null; imported_at: string; closing_minor: number | null; currency: string; reconciled_at: string | null; line_count?: number; unmatched_count?: number }
interface BankLineRow { id: string; posted_at: string; description: string | null; amount_minor: number; reference: string | null; match_status: string; matched_entry_id: string | null; locked: boolean; suggestions?: MatchSuggestion[] }
interface Summary { statement: Statement; statement_closing_minor: number | null; ledger_balance_minor: number; difference_minor: number | null; counts: { matched: number; unmatched: number; excluded: number }; can_reconcile: boolean }

function BankTab({ currency, notify }: { currency: string; notify: Notify }) {
  const { accounts } = useAccounts();
  const banks = accounts.filter((a) => a.subtype === "bank");
  const [statements, setStatements] = useState<Statement[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ statements: Statement[] }>("/api/ledger/bank/statements");
      setStatements(r.statements);
      setSelected((s) => s ?? r.statements[0]?.id ?? null);
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!statements) return <Loading label="Loading statements…" />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        {statements.length > 0 && (
          <Field label="Statement" className="min-w-0 flex-1 sm:max-w-sm">
            <Select value={selected ?? ""} onChange={(e) => setSelected(e.target.value)}>
              {statements.map((s) => <option key={s.id} value={s.id}>{s.filename ?? "Statement"} · {s.imported_at.slice(0, 10)}{s.reconciled_at ? " · reconciled" : ` · ${s.unmatched_count ?? 0} open`}</option>)}
            </Select>
          </Field>
        )}
        <Button touch className="ml-auto" onClick={() => setImporting(true)} disabled={banks.length === 0}><Landmark className="h-4 w-4" aria-hidden /> Import CSV</Button>
      </div>
      {statements.length === 0 ? <Empty title="No bank statements yet" text="Import a CSV export from your bank. Lines are matched against payments, bills and expenses in the books." /> : selected && <StatementView key={selected} id={selected} currency={currency} accounts={accounts} notify={notify} onChanged={load} />}
      <BankFeeds banks={banks} notify={notify} onSynced={load} />
      {importing && <ImportDialog banks={banks} currency={currency} onClose={() => setImporting(false)} onDone={async (id, msg) => { setImporting(false); notify({ tone: "success", text: msg }); setSelected(id); await load(); }} notify={notify} />}
    </div>
  );
}

function ImportDialog({ banks, currency, onClose, onDone, notify }: { banks: Account[]; currency: string; onClose: () => void; onDone: (id: string, msg: string) => void; notify: Notify }) {
  const [accountId, setAccountId] = useState(banks.find((b) => b.system_key === "bank")?.id ?? banks[0]?.id ?? "");
  const [csv, setCsv] = useState("");
  const [filename, setFilename] = useState<string | null>(null);
  const [closing, setClosing] = useState("");
  const [busy, setBusy] = useState(false);
  async function onFile(f: File | undefined) {
    if (!f) return;
    if (f.size > 2_000_000) { notify({ tone: "error", text: "File is larger than 2 MB." }); return; }
    setFilename(f.name);
    setCsv(await f.text());
  }
  async function submit() {
    setBusy(true);
    try {
      const r = await api<{ result: { statement: { id: string } | null; inserted: number; duplicates: number; errors: unknown[] } }>("/api/ledger/bank/statements", {
        method: "POST", body: JSON.stringify({ account_id: accountId, csv, filename, closing_minor: closing ? toMinor(closing, currency) : null }),
      });
      if (!r.result.statement) { notify({ tone: "error", text: "No transactions were found in the file." }); return; }
      onDone(r.result.statement.id, `Imported ${r.result.inserted} line${r.result.inserted === 1 ? "" : "s"}${r.result.duplicates ? `, skipped ${r.result.duplicates} already imported` : ""}.`);
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Import bank statement" description="CSV with a date, a description and either an amount column or debit/credit columns." onClose={onClose}>
      <div className="space-y-3">
        <Field label="Bank account"><Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>{banks.map((b) => <option key={b.id} value={b.id}>{b.code} {b.name}</option>)}</Select></Field>
        <Field label="CSV file"><Input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} /></Field>
        <Field label="Or paste CSV"><Textarea rows={4} value={csv} onChange={(e) => setCsv(e.target.value)} /></Field>
        <Field label="Closing balance (optional)" hint="Used when the file has no balance column."><Input inputMode="decimal" value={closing} onChange={(e) => setClosing(e.target.value)} /></Field>
      </div>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button touch onClick={submit} disabled={busy || !csv.trim() || !accountId}>{busy ? spinner : null} Import</Button>
      </DialogFooter>
    </Dialog>
  );
}

function StatementView({ id, currency, accounts, notify, onChanged }: { id: string; currency: string; accounts: Account[]; notify: Notify; onChanged: () => void }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [lines, setLines] = useState<BankLineRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [categorise, setCategorise] = useState<BankLineRow | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const [s, l] = await Promise.all([api<{ summary: Summary }>(`/api/ledger/bank/statements/${id}`), api<{ lines: BankLineRow[] }>(`/api/ledger/bank/lines?statement_id=${id}&suggest=1`)]);
      setSummary(s.summary);
      setLines(l.lines);
    } catch (e) {
      setError(errText(e));
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  async function run(fn: () => Promise<unknown>, msg: string) {
    setBusy(true);
    try {
      await fn();
      notify({ tone: "success", text: msg });
      await load();
      onChanged();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!summary || !lines) return <Loading label="Loading statement…" />;
  const cur = summary.statement.currency || currency;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-4">
        <Stat label="Statement closing" value={summary.statement_closing_minor === null ? "—" : fmtMoney(summary.statement_closing_minor, cur)} />
        <Stat label="Ledger balance" value={fmtMoney(summary.ledger_balance_minor, cur)} />
        <Stat label="Difference" value={summary.difference_minor === null ? "—" : fmtMoney(summary.difference_minor, cur)} />
        <Stat label="Lines" value={`${summary.counts.matched} matched · ${summary.counts.unmatched} open`} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" touch disabled={busy || summary.counts.unmatched === 0 || Boolean(summary.statement.reconciled_at)} onClick={() => run(() => api(`/api/ledger/bank/statements/${id}`, { method: "POST", body: JSON.stringify({ action: "auto_match" }) }), "Auto-match finished.")}><Wand2 className="h-4 w-4" aria-hidden /> Auto-match</Button>
        <Button touch disabled={busy || !summary.can_reconcile} onClick={() => run(() => api(`/api/ledger/bank/statements/${id}`, { method: "POST", body: JSON.stringify({ action: "reconcile" }) }), "Statement reconciled and locked.")}><Lock className="h-4 w-4" aria-hidden /> Reconcile</Button>
        {summary.statement.reconciled_at && <Pill tone="success">Reconciled {summary.statement.reconciled_at.slice(0, 10)}</Pill>}
      </div>
      <TableScroller label="Bank lines">
        <table className="w-full text-sm">
          <thead className={THEAD}><tr><th className={TH}>Date</th><th className={TH}>Description</th><th className={cn(TH, "text-right")}>Amount</th><th className={TH}>Status</th><th className={TH}>Match</th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id} className="border-t border-border align-top">
                <td className="whitespace-nowrap px-3 py-2">{l.posted_at}</td>
                <td className="max-w-xs px-3 py-2"><div className="truncate" title={l.description ?? ""}>{l.description ?? "—"}</div>{l.reference && <div className="text-xs text-muted-foreground">{l.reference}</div>}</td>
                <td className={cn("px-3 py-2 text-right tabular-nums", l.amount_minor < 0 && "text-red-600 dark:text-red-300")}>{fmtMoney(l.amount_minor, cur)}</td>
                <td className="px-3 py-2"><Pill tone={STATUS_TONE[l.match_status] ?? "neutral"}>{l.locked ? "locked" : l.match_status}</Pill></td>
                <td className="px-3 py-2">
                  {l.match_status === "unmatched" ? (
                    <div className="flex flex-col gap-1">
                      {(l.suggestions ?? []).map((s) => (
                        <Button key={s.entry_id} size="sm" variant="outline" className="h-auto justify-start whitespace-normal py-1 text-left" disabled={busy} onClick={() => run(() => api("/api/ledger/bank/match", { method: "POST", body: JSON.stringify({ line_id: l.id, entry_id: s.entry_id }) }), "Line matched.")}>
                          #{s.number} {s.memo ?? ""} · {s.score}%
                        </Button>
                      ))}
                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setCategorise(l)}>Categorise</Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => api("/api/ledger/bank/lines", { method: "PATCH", body: JSON.stringify({ line_id: l.id, excluded: true }) }), "Line excluded.")}>Exclude</Button>
                      </div>
                    </div>
                  ) : !l.locked ? (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => l.match_status === "excluded" ? api("/api/ledger/bank/lines", { method: "PATCH", body: JSON.stringify({ line_id: l.id, excluded: false }) }) : api("/api/ledger/bank/unmatch", { method: "POST", body: JSON.stringify({ line_id: l.id }) }), "Line reopened.")}><Unlock className="h-4 w-4" aria-hidden /> {l.match_status === "excluded" ? "Include" : "Unmatch"}</Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroller>
      {categorise && <CategoriseDialog line={categorise} accounts={accounts} currency={cur} onClose={() => setCategorise(null)} onDone={async () => { setCategorise(null); notify({ tone: "success", text: "Line categorised." }); await load(); onChanged(); }} notify={notify} />}
    </div>
  );
}

function CategoriseDialog({ line, accounts, currency, onClose, onDone, notify }: { line: BankLineRow; accounts: Account[]; currency: string; onClose: () => void; onDone: () => void; notify: Notify }) {
  const options = accounts.filter((a) => a.subtype !== "bank");
  const [accountId, setAccountId] = useState(options.find((a) => a.system_key === (line.amount_minor < 0 ? "exp_fees" : "other_income"))?.id ?? "");
  const [rates, setRates] = useState<Array<{ id: string; name: string; rate_bp: number }>>([]);
  const [rateId, setRateId] = useState("");
  const [memo, setMemo] = useState(line.description ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => { void api<{ tax_rates?: Array<{ id: string; name: string; rate_bp: number }>; rates?: Array<{ id: string; name: string; rate_bp: number }> }>("/api/tax-rates").then((r) => setRates(r.tax_rates ?? r.rates ?? [])).catch(() => setRates([])); }, []);
  async function save() {
    setBusy(true);
    try {
      await api("/api/ledger/bank/categorise", { method: "POST", body: JSON.stringify({ line_id: line.id, account_id: accountId, tax_rate_id: rateId || null, memo: memo || null }) });
      onDone();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Categorise bank line" description={`${line.posted_at} · ${fmtMoney(line.amount_minor, currency)}`} onClose={onClose}>
      <div className="space-y-3">
        <Field label="Account" required><Select value={accountId} onChange={(e) => setAccountId(e.target.value)}><option value="">Choose…</option>{options.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</Select></Field>
        <Field label="Tax (amount includes tax)"><Select value={rateId} onChange={(e) => setRateId(e.target.value)}><option value="">No tax</option>{rates.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.rate_bp / 100}%)</option>)}</Select></Field>
        <Field label="Memo"><Input value={memo} maxLength={500} onChange={(e) => setMemo(e.target.value)} /></Field>
      </div>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button touch onClick={save} disabled={busy || !accountId}>{busy ? spinner : null} Post and match</Button>
      </DialogFooter>
    </Dialog>
  );
}

/* ─── periods ──────────────────────────────────────────────────────────── */

interface PeriodRow { period_key: string; status: "open" | "closed"; closed_at: string | null }
interface Checklist { period_key: string; items: Array<{ key: string; ok: boolean; count: number; detail: string }>; ready: boolean }

function PeriodsTab({ notify }: { notify: Notify }) {
  const [periods, setPeriods] = useState<PeriodRow[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (period?: string | null) => {
    setError(null);
    try {
      const r = await api<{ periods: PeriodRow[]; checklist: Checklist | null }>(`/api/ledger/periods${period ? `?period=${period}` : ""}`);
      setPeriods(r.periods);
      setChecklist(r.checklist);
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  useEffect(() => { void load(selected); }, [load, selected]);
  async function act(period: string, action: "close" | "reopen", force = false) {
    if (action === "close" && force && !(await confirmDialog({ title: `Close ${period} with open items?`, body: "Postings dated in a closed period are moved to the next open period.", confirmLabel: "Close anyway" }))) return;
    setBusy(true);
    try {
      await api("/api/ledger/periods", { method: "POST", body: JSON.stringify({ period_key: period, action, force }) });
      notify({ tone: "success", text: action === "close" ? `${period} closed.` : `${period} reopened.` });
      await load(selected);
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }
  if (error) return <ErrorState message={error} onRetry={() => load(selected)} />;
  if (!periods) return <Loading label="Loading periods…" />;
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <TableScroller label="Accounting periods">
        <table className="w-full text-sm">
          <thead className={THEAD}><tr><th className={TH}>Period</th><th className={TH}>Status</th><th className={TH}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {periods.map((p) => (
              <tr key={p.period_key} className={cn("border-t border-border", selected === p.period_key && "bg-secondary/40")}>
                <td className="px-3 py-2"><button type="button" className="font-medium text-primary underline-offset-2 hover:underline" onClick={() => setSelected(p.period_key)}>{p.period_key}</button></td>
                <td className="px-3 py-2"><Pill tone={STATUS_TONE[p.status]}>{p.status}</Pill></td>
                <td className="px-3 py-2 text-right">{p.status === "closed" ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => act(p.period_key, "reopen")}>Reopen</Button> : <Button size="sm" variant="ghost" onClick={() => setSelected(p.period_key)}>Checklist</Button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroller>
      <div className="rounded-xl border border-border bg-card p-4">
        {!checklist ? <p className="text-sm text-muted-foreground">Choose a period to see its close checklist.</p> : (
          <>
            <h2 className="mb-3 text-sm font-semibold">Close checklist · {checklist.period_key}</h2>
            <ul className="space-y-2">
              {checklist.items.map((i) => (
                <li key={i.key} className="flex items-start gap-2 text-sm">
                  <Pill tone={i.ok ? "success" : "warning"}>{i.ok ? "OK" : i.count}</Pill>
                  <span>{i.detail}</span>
                </li>
              ))}
            </ul>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              {!checklist.ready && <Button variant="outline" touch disabled={busy} onClick={() => act(checklist.period_key, "close", true)}>Close anyway</Button>}
              <Button touch disabled={busy || !checklist.ready} onClick={() => act(checklist.period_key, "close")}><Lock className="h-4 w-4" aria-hidden /> Close period</Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
