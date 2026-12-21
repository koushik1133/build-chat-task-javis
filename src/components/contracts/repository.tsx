"use client";

import { useCallback, useEffect, useState } from "react";
import { BookmarkPlus, FileSignature, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { useDebouncedValue } from "@/components/ui/hooks";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { LoadMore, usePagedList } from "@/components/ui/load-more";
import { Pill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { fmtDate, fmtMoney } from "@/lib/money/format";
import { cn } from "@/lib/utils";
import type { ExtractedTerms } from "@/lib/contracts/pure";
import {
  CONTRACT_STATUSES,
  CONTRACT_STATUS_LABELS,
  CONTRACT_TYPES,
  CONTRACT_TYPE_LABELS,
  COUNTERPARTY_KINDS,
  type ContractDTO,
  type ContractFilters,
  type SavedViewDTO,
} from "@/lib/contracts/types";
import { ContractDrawer } from "./drawer";
import { ContractStatusPill, errText, inputToMinor, minorToInput, useMembers, type Notify } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const EMPTY: ContractFilters = { status: null, type: null, counterparty_kind: null, tag: null, ending_within_days: null };

function toQuery(f: ContractFilters, q: string, cursor: string | null): string {
  const sp = new URLSearchParams();
  if (f.status) sp.set("status", f.status);
  if (f.type) sp.set("type", f.type);
  if (f.counterparty_kind) sp.set("counterparty_kind", f.counterparty_kind);
  if (f.owner) sp.set("owner", f.owner);
  if (f.tag) sp.set("tag", f.tag);
  if (f.ending_within_days !== null && f.ending_within_days !== undefined) sp.set("ending_within_days", String(f.ending_within_days));
  if (q.trim()) sp.set("q", q.trim());
  if (cursor) sp.set("cursor", cursor);
  sp.set("limit", "50");
  return sp.toString();
}

export function RepositoryTab({ notify, initialOpenId }: { notify: Notify; initialOpenId: string | null }) {
  const [filters, setFilters] = useState<ContractFilters>(EMPTY);
  const [q, setQ] = useState("");
  const query = useDebouncedValue(q, 250);
  const [openId, setOpenId] = useState<string | null>(initialOpenId);
  const [creating, setCreating] = useState(false);
  const [views, setViews] = useState<SavedViewDTO[]>([]);
  const { members, me } = useMembers();

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const r = await api<{ contracts: ContractDTO[]; next_cursor: string | null }>(`/api/contracts?${toQuery(filters, query, cursor)}`);
      return { rows: r.contracts, next_cursor: r.next_cursor };
    },
    [filters, query]
  );
  const list = usePagedList<ContractDTO>(fetchPage);
  const { reload } = list;
  useEffect(() => {
    void reload();
  }, [reload]);

  const loadViews = useCallback(() => {
    api<{ views: SavedViewDTO[] }>("/api/contracts/views").then((r) => setViews(r.views)).catch(() => undefined);
  }, []);
  useEffect(loadViews, [loadViews]);

  async function saveView() {
    const name = window.prompt("Name this view");
    if (!name?.trim()) return;
    try {
      await api("/api/contracts/views", { method: "POST", body: JSON.stringify({ name: name.trim().slice(0, 80), filters: { ...filters, q: query || null } }) });
      notify({ tone: "success", text: "View saved." });
      loadViews();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  async function deleteView(id: string) {
    try {
      await api(`/api/contracts/views/${id}`, { method: "DELETE" });
      loadViews();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    }
  }
  const applyView = (id: string) => {
    const v = views.find((x) => x.id === id);
    if (!v) return;
    setFilters({ ...EMPTY, ...v.filters });
    setQ(v.filters.q ?? "");
  };
  const set = <K extends keyof ContractFilters>(k: K, v: ContractFilters[K]) => setFilters((f) => ({ ...f, [k]: v }));
  const filtered = Boolean(filters.status || filters.type || filters.counterparty_kind || filters.owner || filters.tag || filters.ending_within_days !== null || query);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 xl:flex-row xl:items-end xl:justify-between">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          <Field label="Status">
            <Select value={filters.status ?? ""} onChange={(e) => set("status", (e.target.value || null) as ContractFilters["status"])}>
              <option value="">Any</option>
              {CONTRACT_STATUSES.map((s) => <option key={s} value={s}>{CONTRACT_STATUS_LABELS[s]}</option>)}
            </Select>
          </Field>
          <Field label="Type">
            <Select value={filters.type ?? ""} onChange={(e) => set("type", (e.target.value || null) as ContractFilters["type"])}>
              <option value="">Any</option>
              {CONTRACT_TYPES.map((t) => <option key={t} value={t}>{CONTRACT_TYPE_LABELS[t]}</option>)}
            </Select>
          </Field>
          <Field label="Counterparty">
            <Select value={filters.counterparty_kind ?? ""} onChange={(e) => set("counterparty_kind", (e.target.value || null) as ContractFilters["counterparty_kind"])}>
              <option value="">Any</option>
              {COUNTERPARTY_KINDS.map((k) => <option key={k} value={k} className="capitalize">{k}</option>)}
            </Select>
          </Field>
          <Field label="Owner">
            <Select value={filters.owner ?? ""} onChange={(e) => set("owner", e.target.value || null)}>
              <option value="">Anyone</option>
              {me && <option value={me}>Me</option>}
              {members.filter((m) => m.user_id !== me).map((m) => <option key={m.user_id} value={m.user_id}>{m.email ?? m.role}</option>)}
            </Select>
          </Field>
          <Field label="Ending within">
            <Select value={filters.ending_within_days === null || filters.ending_within_days === undefined ? "" : String(filters.ending_within_days)} onChange={(e) => set("ending_within_days", e.target.value ? Number(e.target.value) : null)}>
              <option value="">Any time</option>
              <option value="30">30 days</option>
              <option value="60">60 days</option>
              <option value="90">90 days</option>
              <option value="180">180 days</option>
            </Select>
          </Field>
          <Field label="Tag">
            <Input value={filters.tag ?? ""} onChange={(e) => set("tag", e.target.value.trim().toLowerCase() || null)} maxLength={40} placeholder="e.g. key-account" />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SearchField value={q} onChange={setQ} label="Search contracts" placeholder="Number, title, counterparty" className="min-w-0 flex-1 xl:w-64 xl:flex-none" />
          <Button type="button" variant="outline" size="icon" touch aria-label="Refresh contracts" onClick={() => void reload()} disabled={list.loading}>
            <RefreshCw className={cn("h-4 w-4", list.loading && "animate-spin motion-reduce:animate-none")} aria-hidden />
          </Button>
          <Button type="button" touch onClick={() => setCreating(true)}><Plus className="h-4 w-4" aria-hidden /> New contract</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-xs text-muted-foreground">Saved views:</span>
        {views.length === 0 && <span className="text-xs text-muted-foreground">none yet</span>}
        {views.map((v) => (
          <span key={v.id} className="inline-flex items-center gap-1 rounded-full border border-border ps-3 pe-1">
            <button type="button" className="min-h-8 text-xs font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => applyView(v.id)}>{v.name}</button>
            <button type="button" className="rounded-full p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Delete view ${v.name}`} onClick={() => void deleteView(v.id)}>
              <Trash2 className="h-3 w-3" aria-hidden />
            </button>
          </span>
        ))}
        {filtered && (
          <>
            <Button type="button" variant="ghost" size="sm" onClick={() => void saveView()}><BookmarkPlus className="h-4 w-4" aria-hidden /> Save view</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => { setFilters(EMPTY); setQ(""); }}>Clear filters</Button>
          </>
        )}
      </div>

      {list.loading ? (
        <Loading label="Loading contracts…" />
      ) : list.error ? (
        <ErrorState message={list.error} onRetry={() => void reload()} />
      ) : list.rows.length === 0 ? (
        <Empty icon={<FileSignature className="h-5 w-5" aria-hidden />} title={filtered ? "No contracts match" : "No contracts yet"} text={filtered ? "Try different filters." : "Create a contract, or start from an accepted quote or a third-party contract you received."} action={!filtered ? <Button touch onClick={() => setCreating(true)}>New contract</Button> : undefined} />
      ) : (
        <>
          <TableScroller label="Contracts">
            <table className="w-full min-w-[860px] text-sm">
              <thead className={THEAD}>
                <tr>
                  <th className={TH}>Contract</th>
                  <th className={TH}>Counterparty</th>
                  <th className={TH}>Type</th>
                  <th className={TH}>Status</th>
                  <th className={TH}>Term</th>
                  <th className={cn(TH, "text-end")}>Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.rows.map((c) => (
                  <tr key={c.id} className="hover:bg-secondary/40">
                    <td className="max-w-[18rem] px-3 py-2">
                      <button type="button" className="inline-flex min-h-11 max-w-full items-center truncate rounded font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" aria-label={`Open contract ${c.number} ${c.title}`} onClick={() => setOpenId(c.id)}>
                        {c.title}
                      </button>
                      <p className="truncate text-xs text-muted-foreground">{c.number}{c.tags.length ? ` · ${c.tags.map((t) => `#${t}`).join(" ")}` : ""}</p>
                    </td>
                    <td className="px-3 py-2"><span className="block truncate">{c.counterparty_name ?? "—"}</span><span className="text-xs capitalize text-muted-foreground">{c.counterparty_kind}</span></td>
                    <td className="px-3 py-2">{CONTRACT_TYPE_LABELS[c.contract_type]}</td>
                    <td className="px-3 py-2"><ContractStatusPill status={c.status} />{c.auto_renew && <Pill tone="info" className="ms-1">auto-renews</Pill>}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">{c.start_date ? fmtDate(c.start_date) : "—"} – {c.end_date ? fmtDate(c.end_date) : "open"}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(c.value_minor, c.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
          <LoadMore hasMore={Boolean(list.cursor)} loading={list.loadingMore} count={list.rows.length} noun="contracts" onMore={list.more} />
        </>
      )}

      {creating && (
        <NewContractDialog
          onClose={() => setCreating(false)}
          onCreated={(c) => {
            setCreating(false);
            notify({ tone: "success", text: `${c.number} created as a draft.` });
            void reload();
            setOpenId(c.id);
          }}
        />
      )}
      {openId && <ContractDrawer id={openId} onClose={() => setOpenId(null)} onChanged={() => void reload()} notify={notify} />}
    </div>
  );
}

/* ─── create ──────────────────────────────────────────────────────────── */

type Mode = "manual" | "quote" | "extract";
interface Option { id: string; label: string }

function NewContractDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (c: ContractDTO) => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [mode, setMode] = useState<Mode>("manual");
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<(typeof COUNTERPARTY_KINDS)[number]>("customer");
  const [cpId, setCpId] = useState("");
  const [cpName, setCpName] = useState("");
  const [cpEmail, setCpEmail] = useState("");
  const [type, setType] = useState<(typeof CONTRACT_TYPES)[number]>("service_agreement");
  const [value, setValue] = useState("0.00");
  const [currency, setCurrency] = useState(workspaceCurrency);
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [autoRenew, setAutoRenew] = useState(false);
  const [renewal, setRenewal] = useState("12");
  const [notice, setNotice] = useState("30");
  const [law, setLaw] = useState("");
  const [tags, setTags] = useState("");
  const [options, setOptions] = useState<Option[]>([]);
  const [quoteId, setQuoteId] = useState("");
  const [quotes, setQuotes] = useState<Option[]>([]);
  const [paste, setPaste] = useState("");
  const [suggestions, setSuggestions] = useState<ExtractedTerms | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOptions([]);
    const url = kind === "supplier" ? "/api/suppliers" : kind === "employee" ? "/api/workforce/staff" : "/api/crm/contacts?limit=200";
    fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((d: Record<string, unknown> | null) => {
        if (!d) return;
        const rows = (d.suppliers ?? d.staff ?? d.contacts ?? []) as Array<Record<string, unknown>>;
        setOptions(rows.slice(0, 300).map((r) => ({ id: String(r.id), label: String(r.name ?? r.display_name ?? r.full_name ?? r.company ?? r.id) })));
      })
      .catch(() => undefined);
  }, [kind]);

  useEffect(() => {
    if (mode !== "quote") return;
    fetch("/api/quotes?status=accepted")
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { quotes?: Array<{ id: string; number: string; status: string; contact_name?: string | null }> } | null) => setQuotes((d?.quotes ?? []).filter((x) => x.status === "accepted").map((x) => ({ id: x.id, label: `${x.number}${x.contact_name ? ` — ${x.contact_name}` : ""}` }))))
      .catch(() => undefined);
  }, [mode]);

  async function extract() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ suggestions: ExtractedTerms }>("/api/contracts/extract", { method: "POST", body: JSON.stringify({ text: paste }) });
      setSuggestions(r.suggestions);
    } catch (e) {
      setError(errText(e, "Could not extract terms"));
    } finally {
      setBusy(false);
    }
  }
  function applySuggestions() {
    const f = suggestions?.fields;
    if (!f) return;
    if (f.title) setTitle(f.title);
    if (f.contract_type) setType(f.contract_type);
    if (f.counterparty_name) setCpName(f.counterparty_name);
    if (f.value_minor !== undefined) setValue(minorToInput(f.value_minor, f.currency || currency));
    if (f.currency) setCurrency(f.currency);
    if (f.start_date) setStart(f.start_date);
    if (f.end_date) setEnd(f.end_date);
    if (f.auto_renew !== undefined) setAutoRenew(f.auto_renew);
    if (f.renewal_term_months) setRenewal(String(f.renewal_term_months));
    if (f.notice_period_days !== undefined) setNotice(String(f.notice_period_days));
    if (f.governing_law) setLaw(f.governing_law);
    setMode("manual");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "quote") {
        const r = await api<{ contract: ContractDTO }>("/api/contracts/from-quote", { method: "POST", body: JSON.stringify({ quote_id: quoteId, ...(title.trim() ? { title: title.trim() } : {}), contract_type: type, start_date: start || null }) });
        onCreated(r.contract);
        return;
      }
      const r = await api<{ contract: ContractDTO }>("/api/contracts", {
        method: "POST",
        body: JSON.stringify({
          title: title.trim(),
          counterparty_kind: kind,
          counterparty_id: cpId || null,
          counterparty_name: cpName.trim() || null,
          counterparty_email: cpEmail.trim() || null,
          contract_type: type,
          value_minor: inputToMinor(value, currency.trim().toUpperCase() || workspaceCurrency),
          currency: currency.trim().toUpperCase() || workspaceCurrency,
          start_date: start || null,
          end_date: end || null,
          auto_renew: autoRenew,
          renewal_term_months: renewal ? Number(renewal) : null,
          notice_period_days: notice ? Number(notice) : null,
          governing_law: law.trim() || null,
          tags: tags.split(",").map((t) => t.trim()).filter(Boolean),
        }),
      });
      if (suggestions && (suggestions.obligations.length > 0)) {
        for (const o of suggestions.obligations) {
          await api(`/api/contracts/${r.contract.id}/obligations`, { method: "POST", body: JSON.stringify({ kind: o.kind, title: o.title, detail: o.detail ?? null, due_date: o.due_date ?? null, source: "extracted" }) }).catch(() => undefined);
        }
      }
      onCreated(r.contract);
    } catch (err) {
      setError(errText(err, "Could not create the contract"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="New contract" description="Start blank, from an accepted quote, or from a contract you received." onClose={onClose} size="lg">
      <form onSubmit={submit} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="flex flex-wrap gap-2" role="group" aria-label="Start from">
          {(["manual", "quote", "extract"] as const).map((m) => (
            <Button key={m} type="button" size="sm" touch variant={mode === m ? "default" : "outline"} aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m === "manual" ? "Blank" : m === "quote" ? "Accepted quote" : <><Sparkles className="h-4 w-4" aria-hidden /> Extract from text</>}
            </Button>
          ))}
        </div>

        {mode === "extract" && (
          <div className="space-y-3">
            <Field label="Contract text" hint="Paste the third-party contract. AI suggests terms; you confirm every value before anything is saved.">
              <Textarea value={paste} onChange={(e) => setPaste(e.target.value)} rows={8} maxLength={200_000} />
            </Field>
            <Button type="button" variant="outline" touch onClick={() => void extract()} disabled={busy || paste.trim().length < 20}><Sparkles className="h-4 w-4" aria-hidden /> Suggest terms</Button>
            {suggestions && (
              <div className="rounded-lg border border-border bg-secondary/30 p-3 text-sm">
                <p className="mb-2 font-medium">Suggested — review before applying</p>
                <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
                  {Object.entries(suggestions.fields).map(([k, v]) => (
                    <div key={k} className="flex gap-2"><dt className="text-muted-foreground">{k.replace(/_/g, " ")}</dt><dd className="truncate font-medium">{String(v)}</dd></div>
                  ))}
                </dl>
                {suggestions.obligations.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{suggestions.obligations.length} obligation(s) will be added as “extracted”: {suggestions.obligations.map((o) => o.title).join("; ")}</p>}
                {suggestions.dropped.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Ignored invalid values: {suggestions.dropped.join(", ")}</p>}
                <Button type="button" size="sm" className="mt-3" onClick={applySuggestions}>Apply to form</Button>
              </div>
            )}
          </div>
        )}

        {mode === "quote" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Accepted quote" required>
              <Select value={quoteId} onChange={(e) => setQuoteId(e.target.value)} required>
                <option value="">Choose…</option>
                {quotes.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </Select>
            </Field>
            <Field label="Title" hint="Optional"><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} /></Field>
            <Field label="Type">
              <Select value={type} onChange={(e) => setType(e.target.value as typeof type)}>{CONTRACT_TYPES.map((t) => <option key={t} value={t}>{CONTRACT_TYPE_LABELS[t]}</option>)}</Select>
            </Field>
            <Field label="Start date"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          </div>
        ) : mode === "manual" ? (
          <>
            <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} /></Field>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Counterparty kind">
                <Select value={kind} onChange={(e) => { setKind(e.target.value as typeof kind); setCpId(""); }}>{COUNTERPARTY_KINDS.map((k) => <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}</option>)}</Select>
              </Field>
              <Field label="Existing record" hint="Or type a name">
                <Select value={cpId} onChange={(e) => setCpId(e.target.value)}>
                  <option value="">None</option>
                  {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </Select>
              </Field>
              <Field label="Type">
                <Select value={type} onChange={(e) => setType(e.target.value as typeof type)}>{CONTRACT_TYPES.map((t) => <option key={t} value={t}>{CONTRACT_TYPE_LABELS[t]}</option>)}</Select>
              </Field>
            </div>
            {!cpId && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Counterparty name" required><Input value={cpName} onChange={(e) => setCpName(e.target.value)} required maxLength={200} /></Field>
                <Field label="Signer email"><Input type="email" value={cpEmail} onChange={(e) => setCpEmail(e.target.value)} maxLength={320} /></Field>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-4">
              <Field label="Value"><Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} /></Field>
              <Field label="Currency"><Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} /></Field>
              <Field label="Start"><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
              <Field label="End"><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Notice period (days)"><Input type="number" min={0} max={730} value={notice} onChange={(e) => setNotice(e.target.value)} /></Field>
              <Field label="Renewal term (months)"><Input type="number" min={1} max={120} value={renewal} onChange={(e) => setRenewal(e.target.value)} /></Field>
              <Field label="Governing law"><Input value={law} onChange={(e) => setLaw(e.target.value)} maxLength={120} /></Field>
            </div>
            <div className="flex flex-wrap items-end gap-4">
              <Checkbox checked={autoRenew} onChange={(e) => setAutoRenew(e.target.checked)} label="Renews automatically" />
              <Field label="Tags" hint="Comma separated" className="min-w-[12rem] flex-1"><Input value={tags} onChange={(e) => setTags(e.target.value)} maxLength={400} /></Field>
            </div>
          </>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          {mode !== "extract" && <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Create draft"}</Button>}
        </DialogFooter>
      </form>
    </Dialog>
  );
}
