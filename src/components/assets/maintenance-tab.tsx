"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import type { MaintenanceDTO } from "@/lib/assets/assets";
import { errText, type Notice } from "@/components/manufacturing/shared";

/** Open maintenance grouped by week (calendar-style list), overdue first. */
export function MaintenanceTab({ notify, onOpenAsset }: { notify: (n: Notice) => void; onOpenAsset: (codeOrId: string) => void }) {
  const [items, setItems] = useState<MaintenanceDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setItems((await api<{ maintenance: MaintenanceDTO[] }>("/api/assets/maintenance?open=1")).maintenance);
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load maintenance"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const groups = useMemo(() => {
    const out = new Map<string, MaintenanceDTO[]>();
    for (const m of items ?? []) {
      let key = "Unscheduled";
      if (m.overdue) key = "Overdue";
      else if (m.due_at) {
        const d = new Date(m.due_at);
        const monday = new Date(d);
        monday.setDate(d.getDate() - ((d.getDay() + 6) % 7));
        key = `Week of ${monday.toLocaleDateString()}`;
      }
      out.set(key, [...(out.get(key) ?? []), m]);
    }
    return [...out];
  }, [items]);
  async function done(id: string) {
    try {
      await api(`/api/assets/maintenance/${id}`, { method: "POST", body: "{}" });
      notify({ tone: "success", text: "Marked done" });
      await load();
    } catch (e) {
      notify({ tone: "error", text: errText(e, "Could not save") });
    }
  }
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!items) return <Loading label="Loading maintenance…" />;
  if (items.length === 0) return <Empty title="No open maintenance" text="Schedule preventive work, inspections or repairs from an asset. Due items become tasks (or tickets for repairs) automatically." />;
  return (
    <div className="space-y-5">
      {groups.map(([label, list]) => (
        <section key={label} aria-label={label}>
          <h3 className={`mb-2 text-sm font-semibold ${label === "Overdue" ? "text-destructive" : ""}`}>{label}</h3>
          <ul className="divide-y divide-border rounded-md border border-border">
            {list.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                <button type="button" className="font-medium text-primary hover:underline" onClick={() => onOpenAsset(m.asset_code ?? m.asset_id)}>{m.asset_name ?? "Asset"}</button>
                <span>{m.title ?? m.kind}</span>
                <Pill tone={m.kind === "repair" ? "danger" : m.kind === "inspection" ? "info" : "neutral"}>{m.kind}</Pill>
                {m.due_at && <span className="text-muted-foreground">{new Date(m.due_at).toLocaleDateString()}</span>}
                {m.ref_kind && <span className="text-xs text-muted-foreground">{m.ref_kind} created</span>}
                <Button size="sm" variant="outline" touch className="ml-auto" onClick={() => void done(m.id)}>Done</Button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
