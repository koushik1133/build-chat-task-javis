"use client";

import { useCallback, useEffect, useState } from "react";
import { Inbox, RefreshCw, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { requestJson } from "./request";

export interface Revision {
  id: string;
  source: string;
  prompt: string | null;
  created_at: string;
}

export function revisionLabel(r: Pick<Revision, "source" | "prompt">): string {
  if (r.source === "initial") return "First version";
  if (r.source === "manual") return "Edited by hand";
  if (r.source === "rebuild") return "Rebuilt";
  if (r.prompt) return r.prompt.length > 90 ? `${r.prompt.slice(0, 89)}…` : r.prompt;
  return r.source;
}

function useLoad<T>(url: string, pick: (body: Record<string, unknown>) => T, version = 0) {
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    setError("");
    try {
      setValue(pick(await requestJson<Record<string, unknown>>(url)));
    } catch (e) {
      setError((e as Error).message);
    }
    // `pick` is written inline by callers; the address decides what is loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  useEffect(() => {
    void load();
  }, [load, version]);
  return { value, error, load };
}

export function HistoryPanel({
  siteId,
  version,
  busy,
  unsaved,
  onRestore,
}: {
  siteId: string;
  /** Changes whenever a new version has been saved. */
  version: number;
  busy: boolean;
  unsaved: boolean;
  onRestore: (revisionId: string) => Promise<void>;
}) {
  const { value, error, load } = useLoad<Revision[]>(`/api/build/sites/${siteId}/history`, (b) => (Array.isArray(b.revisions) ? (b.revisions as Revision[]) : []), version);

  async function restore(r: Revision) {
    const body = unsaved ? "Your unsaved changes will be replaced." : "This becomes the current draft. Publish again to make it public.";
    if (!(await confirmDialog({ title: "Restore this version?", body, confirmLabel: "Restore" }))) return;
    await onRestore(r.id);
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!value) return <SkeletonList count={4} itemClassName="h-14" label="Loading versions" />;
  if (!value.length) return <Empty title="No saved versions yet" text="A version is kept each time you save." />;
  return (
    <ol className="space-y-1.5" aria-label="Saved versions, newest first">
      {[...value].reverse().map((r, i) => (
        <li key={r.id} className="flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-2">
          <span className="min-w-0 flex-1">
            <span className="block break-words text-sm font-medium">{revisionLabel(r)}</span>
            <span className="block text-xs text-muted-foreground">
              {new Date(r.created_at).toLocaleString()}
              {i === 0 ? " · latest" : ""}
            </span>
          </span>
          <Button size="sm" variant="outline" touch disabled={busy} onClick={() => void restore(r)}>
            <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Restore
          </Button>
        </li>
      ))}
    </ol>
  );
}

type Lead = { id: string; created_at: string; data: Record<string, unknown> };

export function LeadsPanel({ siteId }: { siteId: string }) {
  const { value, error, load } = useLoad<Lead[]>(`/api/build/sites/${siteId}/leads`, (b) => (Array.isArray(b.leads) ? (b.leads as Lead[]) : []));
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Messages sent through the site&apos;s forms.</p>
        <Button aria-label="Refresh messages" size="icon-sm" variant="outline" touch onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !value ? (
        <SkeletonList count={3} label="Loading messages" />
      ) : !value.length ? (
        <Empty icon={<Inbox className="h-5 w-5" />} title="No messages yet" text="When a visitor sends the contact form, it appears here." />
      ) : (
        <ul className="space-y-2">
          {value.map((lead) => (
            <li key={lead.id} className="rounded-lg border border-border bg-background p-3 text-xs">
              <p className="mb-1.5 text-muted-foreground">{new Date(lead.created_at).toLocaleString()}</p>
              <dl>
                {Object.entries(lead.data).map(([k, v]) => (
                  <div key={k} className="mb-1 last:mb-0">
                    <dt className="inline font-semibold capitalize">{k}: </dt>
                    <dd className="inline [overflow-wrap:anywhere]">{typeof v === "string" ? v : JSON.stringify(v)}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type View = { id: string; path: string; user_agent: string; created_at: string };

export function VisitsPanel({ siteId }: { siteId: string }) {
  const { value, error, load } = useLoad<View[]>(`/api/build/sites/${siteId}/analytics`, (b) => (Array.isArray(b.analytics) ? (b.analytics as View[]) : []));
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!value) return <SkeletonList count={3} label="Loading visits" />;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm">
          <span className="text-2xl font-bold tabular-nums">{value.length >= 200 ? "200+" : value.length}</span>{" "}
          <span className="text-muted-foreground">page {value.length === 1 ? "view" : "views"}</span>
        </p>
        <Button aria-label="Refresh visits" size="icon-sm" variant="outline" touch onClick={() => void load()}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
        </Button>
      </div>
      {!value.length && <p className="text-xs text-muted-foreground">No views yet. They appear once people open your published link.</p>}
      <ul className="space-y-1.5">
        {value.slice(0, 20).map((v) => (
          <li key={v.id} className="rounded border border-border bg-background p-2 text-xs">
            <p className="font-medium [overflow-wrap:anywhere]">{v.path}</p>
            <p className="truncate text-muted-foreground" title={v.user_agent}>{v.user_agent}</p>
            <p className="text-muted-foreground">{new Date(v.created_at).toLocaleString()}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
