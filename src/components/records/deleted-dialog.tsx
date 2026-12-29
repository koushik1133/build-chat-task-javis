"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { fmtDate } from "@/lib/money/format";
import type { RecordItem, RecordType } from "@/lib/records/types";
import { Banner, Empty, ErrorState, SkeletonList, StagePill, api } from "./shared";

/** Deleted records of one type, each with a Restore button. Only offered to people who can edit records. */
export function DeletedRecordsDialog({ type, onClose, onRestored }: { type: RecordType; onClose: () => void; onRestored: (rec: RecordItem) => void }) {
  const [rows, setRows] = useState<RecordItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restored, setRestored] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const r = await api<{ records: RecordItem[]; has_more: boolean }>(`/api/records/${encodeURIComponent(type.slug)}?deleted=1`);
      setRows(r.records);
      setHasMore(r.has_more);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load deleted records.");
    }
  }, [type.slug]);
  useEffect(() => {
    void load();
  }, [load]);

  async function restore(rec: RecordItem) {
    setBusyId(rec.id);
    setError(null);
    setRestored(null);
    try {
      const r = await api<{ record: RecordItem }>(`/api/records/${encodeURIComponent(type.slug)}/${encodeURIComponent(rec.id)}/restore`, { method: "POST" });
      setRows((prev) => prev?.filter((x) => x.id !== rec.id) ?? prev);
      setRestored(r.record.title);
      onRestored(r.record);
      if (hasMore) void load(); // brings in the next older one
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not restore the record.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Dialog title="Recently deleted" description="Restore a record to put it back in the list, with its comments, links and files." onClose={onClose}>
      {error && (
        <Banner tone="error" onDismiss={() => setError(null)}>
          {error}
        </Banner>
      )}
      <div role="status">{restored !== null && <Banner tone="success">Restored “{restored}”.</Banner>}</div>
      {loadError ? (
        <ErrorState message={loadError} onRetry={() => void load()} />
      ) : rows === null ? (
        <SkeletonList label="Loading deleted records" />
      ) : rows.length === 0 ? (
        <Empty icon={<Trash2 className="h-5 w-5" />} title="Nothing to restore" text="Records you delete are listed here." />
      ) : (
        <>
          <ul className="divide-y divide-border">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{r.title}</p>
                  <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <StagePill stage={r.stage} stages={type.stages} />
                    <span>Deleted {fmtDate(r.deleted_at)}</span>
                  </p>
                </div>
                <Button variant="outline" size="sm" touch onClick={() => void restore(r)} disabled={busyId !== null} aria-label={`Restore ${r.title}`}>
                  {busyId === r.id ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />} Restore
                </Button>
              </li>
            ))}
          </ul>
          {hasMore && <p className="mt-3 text-xs text-muted-foreground">Only the {rows.length} most recently deleted are shown. Restore some to see older ones.</p>}
        </>
      )}
    </Dialog>
  );
}
