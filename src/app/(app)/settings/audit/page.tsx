"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, RefreshCw, ScrollText, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LoadMore } from "@/components/ui/load-more";
import { PageContainer } from "@/components/page-container";
import { cn, timeAgo } from "@/lib/utils";
import { AUDIT_CATEGORIES, AUDIT_CATEGORY_LABELS } from "@/lib/audit-categories";
import { eventName } from "@/components/settings/event-name";
import { RecordPicker } from "@/components/ui/record-picker";
import type { LookupKind } from "@/lib/lookup/kinds";

/** Record types whose history can be found by searching for the record itself. */
const SEARCHABLE: Record<string, LookupKind> = {
  contact: "contact", crm_contact: "contact", invoice: "invoice", quote: "quote", booking: "booking", service_job: "service_job",
  product: "product", supplier: "supplier", expense: "expense",
};

interface AuditEntry {
  id: string;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  diff: Record<string, [unknown, unknown]> | null;
  ip: string | null;
  created_at: string;
}

const ACTION_STYLES: Record<string, string> = {
  create: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  update: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  delete: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  restore: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
};

const words = (s: string) => (s.charAt(0).toUpperCase() + s.slice(1)).replace(/_/g, " ");

function fmt(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string") return v.length > 120 ? `${v.slice(0, 117)}…` : v;
  try {
    const s = JSON.stringify(v);
    return s.length > 120 ? `${s.slice(0, 117)}…` : s;
  } catch {
    return String(v);
  }
}

export default function AuditSettingsPage() {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [entity, setEntity] = useState("");
  const [entityId, setEntityId] = useState("");
  const [category, setCategory] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const load = useCallback(async (after?: string | null) => {
    if (after) setLoadingMore(true);
    else setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (entity.trim()) params.set("entity", entity.trim());
      if (entityId.trim()) params.set("entityId", entityId.trim());
      if (category) params.set("category", category);
      if (from) params.set("from", new Date(from).toISOString());
      if (to) params.set("to", new Date(`${to}T23:59:59`).toISOString());
      if (after) params.set("cursor", after);
      const res = await fetch(`/api/audit?${params.toString()}`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.detail ?? data?.error ?? "Could not load the audit log.");
      const next: AuditEntry[] = data.entries ?? [];
      setEntries((prev) => {
        if (!after) return next;
        const seen = new Set(prev.map((e) => e.id));
        return [...prev, ...next.filter((e) => !seen.has(e.id))];
      });
      setCursor(typeof data.next_cursor === "string" ? data.next_cursor : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the audit log.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [entity, entityId, category, from, to]);

  useEffect(() => { void load(); }, [load]);

  const entities = Array.from(new Set(entries.map((e) => e.entity))).sort();

  return (
    <PageContainer
      wide
      title="Audit Log"
      description="Every change made in this workspace: who did it, what changed, and when."
      tooltip="Rows are written automatically when records are created, edited, deleted or restored."
    >
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Record type</span>
            <input list="audit-entities" value={entity} onChange={(e) => { setEntity(e.target.value); setEntityId(""); }}
              placeholder="All records"
              className="w-44 rounded-md border border-border bg-background px-3 py-2 text-sm" />
            <datalist id="audit-entities">
              {entities.map((e) => <option key={e} value={e} />)}
            </datalist>
          </label>
          {SEARCHABLE[entity.trim()] ? (
            <div className="w-64 text-sm">
              <span className="mb-1 block text-xs font-medium text-muted-foreground">Which one</span>
              <RecordPicker kind={SEARCHABLE[entity.trim()]} value={entityId} onChange={(next) => setEntityId(next)} aria-label="Which record" placeholder="Any" />
            </div>
          ) : entityId ? (
            <Button variant="outline" onClick={() => setEntityId("")}>
              <X className="h-4 w-4" aria-hidden /> Showing one record. Show all
            </Button>
          ) : null}
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">Category</span>
            <select value={category} onChange={(e) => setCategory(e.target.value)} className="w-48 rounded-md border border-border bg-background px-3 py-2 text-sm">
              <option value="">All categories</option>
              {AUDIT_CATEGORIES.map((c) => <option key={c} value={c}>{AUDIT_CATEGORY_LABELS[c]}</option>)}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">From</span>
            <input aria-label="From date" type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-muted-foreground">To</span>
            <input aria-label="To date" type="date" value={to} onChange={(e) => setTo(e.target.value)} className="rounded-md border border-border bg-background px-3 py-2 text-sm" />
          </label>
        </div>
        <div className="flex gap-2">
        <a href={`/api/audit?${new URLSearchParams({ format: "csv", ...(category ? { category } : {}), ...(entity.trim() ? { entity: entity.trim() } : {}), ...(from ? { from: new Date(from).toISOString() } : {}), ...(to ? { to: new Date(`${to}T23:59:59`).toISOString() } : {}) }).toString()}`}
          className="inline-flex items-center rounded-md border border-border px-3 py-2 text-sm font-medium hover:bg-muted" download>
          Export CSV
        </a>
        <Button variant="outline" onClick={() => void load()} disabled={loading} aria-label="Refresh audit log">
          {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="mr-2 h-4 w-4" aria-hidden />}
          Refresh
        </Button>
        </div>
      </div>

      {error && (
        <div role="alert" className="mb-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <div className="min-w-0 flex-1">{error}</div>
          <button onClick={() => setError(null)} aria-label="Dismiss" className="shrink-0 opacity-70 hover:opacity-100">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}

      {loading && entries.length === 0 && (
        <div className="flex items-center justify-center py-16 text-muted-foreground" role="status" aria-live="polite">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" aria-hidden /> Loading audit log…
        </div>
      )}

      {!loading && entries.length === 0 && !error && (
        <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
          <ScrollText className="mx-auto mb-3 h-6 w-6" aria-hidden />
          No audit entries yet. Changes will show up here as your team works.
        </div>
      )}

      {entries.length > 0 && (
        <ol className="relative ml-2 border-l border-border pl-6" aria-label="Audit timeline">
          {entries.map((e) => {
            const diffKeys = e.diff ? Object.keys(e.diff) : [];
            return (
              <li key={e.id} className="relative mb-6">
                <span className="absolute -left-[31px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-background bg-foreground/70" aria-hidden />
                <div className="rounded-xl border border-border bg-card p-4">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium",
                      ACTION_STYLES[e.action] ?? "bg-secondary text-secondary-foreground")}>
                      {e.action.includes(".") ? eventName(e.action) : e.action}
                    </span>
                    <span className="font-medium">{words(e.entity)}</span>
                    {e.entity_id && e.entity_id !== entityId && (
                      <button type="button" onClick={() => { setEntity(e.entity); setEntityId(e.entity_id ?? ""); }} className="rounded text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        Only this one
                      </button>
                    )}
                    <span className="ml-auto text-xs text-muted-foreground" title={new Date(e.created_at).toLocaleString()}>
                      {timeAgo(e.created_at)}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    by {e.actor_email ?? (e.actor_id ? `someone (${e.actor_id.slice(0, 8)})` : "the system")}{e.ip ? ` · ${e.ip}` : ""}
                  </p>
                  {diffKeys.length > 0 && (
                    <table className="mt-3 w-full table-fixed text-xs">
                      <tbody>
                        {diffKeys.map((k) => (
                          <tr key={k} className="border-t border-border/60">
                            <td className="w-1/4 py-1 pr-3 align-top text-muted-foreground [overflow-wrap:anywhere]">{words(k)}</td>
                            <td className="py-1 pr-3 align-top text-red-700 line-through [overflow-wrap:anywhere] dark:text-red-400">{fmt(e.diff?.[k]?.[0])}</td>
                            <td className="py-1 align-top text-emerald-700 [overflow-wrap:anywhere] dark:text-emerald-400">{fmt(e.diff?.[k]?.[1])}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {entries.length > 0 && <LoadMore hasMore={Boolean(cursor)} loading={loadingMore} count={entries.length} onMore={() => load(cursor)} noun="entries" />}
    </PageContainer>
  );
}
