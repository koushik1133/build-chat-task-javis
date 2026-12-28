"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { DEFAULT_CLOSED_MESSAGE, DEFAULT_OPEN_MESSAGE } from "@/lib/sales/types.shared";
import type { MissedCallSettings } from "@/lib/sales/types";
import { OperatorDetails } from "@/components/settings/operator-details";
import { errorText, type Notice } from "./shared";

interface Data {
  settings: MissedCallSettings;
  calls: Array<{ id: string; from_number: string; call_status: string | null; outcome: string | null; created_at: string }>;
  connected: boolean;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const OUTCOME: Record<string, string> = {
  texted: "Text sent",
  simulated: "Text simulated (no phone account connected)",
  failed: "Text could not be sent",
  "skipped:off": "Text back is off",
  "skipped:number": "Number cannot receive texts",
  "skipped:opted_out": "Opted out",
  "skipped:recent": "Already texted in the last 12 hours",
  "skipped:daily_limit": "Daily limit reached",
};
const clock = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const minutes = (v: string) => {
  const [h, m] = v.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** Missed call text back: on or off, the two messages, opening hours and the latest calls. */
export function MissedCallCard({ notify, canEdit }: { notify: (n: Notice) => void; canEdit: boolean }) {
  const [data, setData] = useState<Data | null>(null);
  const [s, setS] = useState<MissedCallSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const d = await api<Data>("/api/sales/missed-calls");
      setData(d);
      setS(d.settings);
    } catch (e) {
      setError(errorText(e, "Could not load missed calls"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (error) return <Banner tone="info">{error}</Banner>;
  if (!data || !s) return null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ settings: MissedCallSettings }>("/api/sales/missed-calls", { method: "PUT", body: JSON.stringify(s) });
      setS(r.settings);
      notify({ tone: "success", text: "Missed call settings saved." });
    } catch (err) {
      notify({ tone: "error", text: errorText(err, "Could not save") });
    } finally {
      setBusy(false);
    }
  }
  const setHour = (day: number, p: Partial<{ start_minute: number; end_minute: number }> | null) =>
    setS((v) => {
      if (!v) return v;
      const rest = v.hours.filter((h) => h.weekday !== day);
      if (p === null) return { ...v, hours: rest };
      const cur = v.hours.find((h) => h.weekday === day) ?? { weekday: day, start_minute: 540, end_minute: 1020 };
      return { ...v, hours: [...rest, { ...cur, ...p }].sort((a, b) => a.weekday - b.weekday) };
    });

  return (
    <section aria-labelledby="missed-calls" className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h3 id="missed-calls" className="font-semibold">Missed call text back</h3>
      <p className="text-sm text-muted-foreground">When nobody helps a caller, they get one text. Each number gets at most one in 12 hours, and people who opted out get none.</p>
      <div className="text-muted-foreground"><OperatorDetails>Set the phone number&apos;s call status address to <code dir="ltr" className="break-all">/api/integrations/voice/status</code>.</OperatorDetails></div>
      {!data.connected && <Banner tone="info">No phone account is connected, so texts are recorded but not sent.</Banner>}
      <form onSubmit={save} className="space-y-3">
        <Checkbox checked={s.enabled} disabled={!canEdit} onChange={(e) => setS({ ...s, enabled: e.target.checked })} label="Text callers we miss" />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Message while open" hint="{business} becomes your business name."><Textarea rows={3} maxLength={320} value={s.open_message} placeholder={DEFAULT_OPEN_MESSAGE} disabled={!canEdit} onChange={(e) => setS({ ...s, open_message: e.target.value })} /></Field>
          <Field label="Message while closed"><Textarea rows={3} maxLength={320} value={s.closed_message} placeholder={DEFAULT_CLOSED_MESSAGE} disabled={!canEdit} onChange={(e) => setS({ ...s, closed_message: e.target.value })} /></Field>
        </div>
        <details>
          <summary className="min-h-11 cursor-pointer text-sm font-medium sm:min-h-0">Opening hours ({s.hours.length ? "custom" : "from your main calendar"})</summary>
          <ul className="mt-2 space-y-1">
            {DAYS.map((d, i) => {
              const h = s.hours.find((x) => x.weekday === i);
              return (
                <li key={d} className="flex flex-wrap items-center gap-2 text-sm">
                  <Checkbox checked={Boolean(h)} disabled={!canEdit} onChange={(e) => setHour(i, e.target.checked ? {} : null)} label={d} labelClassName="w-32" />
                  {h && (
                    <>
                      <Input type="time" aria-label={`${d} opens`} className="w-32" value={clock(h.start_minute)} disabled={!canEdit} onChange={(e) => setHour(i, { start_minute: minutes(e.target.value) })} />
                      <Input type="time" aria-label={`${d} closes`} className="w-32" value={clock(h.end_minute)} disabled={!canEdit} onChange={(e) => setHour(i, { end_minute: minutes(e.target.value) || 1440 })} />
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
        {canEdit && <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Save"}</Button>}
      </form>
      {data.calls.length > 0 && (
        <ul className="divide-y divide-border text-sm">
          {data.calls.slice(0, 10).map((c) => (
            <li key={c.id} className="flex flex-wrap justify-between gap-2 py-2"><span dir="ltr">{c.from_number}</span><span className="text-muted-foreground">{OUTCOME[c.outcome ?? ""] ?? c.outcome} · {new Date(c.created_at).toLocaleString()}</span></li>
          ))}
        </ul>
      )}
    </section>
  );
}
