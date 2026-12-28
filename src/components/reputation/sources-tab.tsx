"use client";

import { useCallback, useEffect, useState } from "react";
import { Link2, Loader2, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Pill, type Tone } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import { fmtDate } from "@/lib/money/format";
import type { ReputationSettings } from "@/lib/reputation/settings";
import type { SourceDTO } from "@/lib/reputation/sources";
import { errText, type Notice } from "./shared";

const TONE: Record<string, Tone> = { active: "success", pending: "warning", error: "danger", paused: "neutral" };
const LABEL: Record<string, string> = { active: "Connected", pending: "Choose a location", error: "Problem", paused: "Disconnected" };
const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

/** Review sources, low rating alerts and reply style. */
export function SourcesTab({ onNotice, onChanged }: { onNotice: (n: Notice) => void; onChanged: () => void }) {
  const [sources, setSources] = useState<SourceDTO[] | null>(null);
  const [google, setGoogle] = useState<{ configured: boolean; reason: string | null }>({ configured: false, reason: null });
  const [settings, setSettings] = useState<ReputationSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [choose, setChoose] = useState<SourceDTO | null>(null);
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [s, x] = await Promise.all([api<{ sources: SourceDTO[]; google: { configured: boolean; reason: string | null } }>("/api/reputation/sources"), api<{ settings: ReputationSettings }>("/api/reputation/settings")]);
      setSources(s.sources);
      setGoogle(s.google);
      setSettings(x.settings);
    } catch (e) {
      setError(errText(e, "Could not load sources."));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(key: string, fn: () => Promise<string>) {
    setBusy(key);
    try {
      onNotice({ tone: "success", text: await fn() });
      onChanged();
    } catch (e) {
      onNotice({ tone: "error", text: errText(e, "Action failed.") });
    } finally {
      await load();
      setBusy(null);
    }
  }
  const post = <T,>(path: string, body: unknown) => api<T>(path, { method: "POST", body: JSON.stringify(body) });

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!sources || !settings) return <Loading label="Loading sources…" className="rounded-xl border border-border bg-card" />;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2">
        {google.configured ? (
          <Button asChild touch><a href="/api/reputation/oauth/start"><Link2 className="h-4 w-4" aria-hidden /> Connect Google Business Profile</a></Button>
        ) : (
          <Button touch disabled><Link2 className="h-4 w-4" aria-hidden /> Connect Google Business Profile</Button>
        )}
        <Button variant="outline" touch disabled={busy !== null} onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden /> Add a review site by hand</Button>
        {!sources.some((s) => s.kind === "simulated") && (
          <Button variant="ghost" touch disabled={busy !== null} onClick={() => void run("sim", async () => { const r = await post<{ source: SourceDTO }>("/api/reputation/sources", { kind: "simulated" }); await post(`/api/reputation/sources/${r.source.id}`, { action: "sync" }); return "Sample reviews added. They never show on public pages."; })}>Try with sample reviews</Button>
        )}
      </div>
      {!google.configured && <p className="text-sm text-muted-foreground">Connecting Google is not switched on for this account yet. Please contact support. Until then you can add reviews by hand or import them from a file.</p>}

      {sources.length === 0 ? (
        <Empty icon={<Link2 className="h-5 w-5" />} title="No review sites yet" text="Connect Google, add a site by hand, or import reviews from a spreadsheet file in the inbox." />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card" aria-label="Review sources">
          {sources.map((s) => (
            <li key={s.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{s.name} {s.can_reply && <Pill tone={TONE[s.status] ?? "neutral"}>{LABEL[s.status] ?? s.status}</Pill>}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">{s.can_reply ? (s.last_sync_at ? `Last checked ${fmtDate(s.last_sync_at)}` : "Not checked yet") : "Added by hand"}{s.last_error && ` · ${s.last_error}`}</p>
              </div>
              {s.can_reply && (
                <div className="flex flex-wrap gap-2">
                  {s.status === "pending" && <Button size="sm" touch onClick={() => setChoose(s)}>Choose location</Button>}
                  {(s.status === "active" || s.status === "error") && <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void run(s.id, async () => { const r = await post<{ result: { created: number; error: string | null } }>(`/api/reputation/sources/${s.id}`, { action: "sync" }); if (r.result.error) throw new Error(r.result.error); return `${r.result.created} new reviews.`; })}>{busy === s.id ? spinner : <RefreshCw className="h-3.5 w-3.5" aria-hidden />} Check now</Button>}
                  {s.status !== "paused" && <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => void (async () => { if (await confirmDialog({ title: "Disconnect this source?", body: "Reviews already collected stay. The saved connection is erased.", confirmLabel: "Disconnect", tone: "danger" })) await run(s.id, async () => { await post(`/api/reputation/sources/${s.id}`, { action: "disconnect" }); return "Disconnected."; }); })()}>Disconnect</Button>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <section className="space-y-3 rounded-xl border border-border bg-card p-4">
        <h2 className="text-sm font-semibold">Alerts and replies</h2>
        <Checkbox label="Open a ticket when a low rating comes in" checked={settings.alerts_enabled} onChange={(e) => setSettings({ ...settings, alerts_enabled: e.target.checked })} />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Low rating is"><Select value={String(settings.low_rating_threshold)} onChange={(e) => setSettings({ ...settings, low_rating_threshold: Number(e.target.value) })}>{[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} or less</option>)}</Select></Field>
          <Field label="Reply tone"><Select value={settings.reply_tone} onChange={(e) => setSettings({ ...settings, reply_tone: e.target.value as ReputationSettings["reply_tone"] })}><option value="warm">Warm</option><option value="neutral">Neutral</option><option value="formal">Formal</option></Select></Field>
          <Field label="Signature"><Input value={settings.reply_signature ?? ""} maxLength={200} onChange={(e) => setSettings({ ...settings, reply_signature: e.target.value || null })} placeholder="The team" /></Field>
        </div>
        <Button touch disabled={busy !== null} onClick={() => void run("settings", async () => { await api("/api/reputation/settings", { method: "PUT", body: JSON.stringify({ alerts_enabled: settings.alerts_enabled, low_rating_threshold: settings.low_rating_threshold, reply_tone: settings.reply_tone, reply_signature: settings.reply_signature }) }); return "Saved."; })}>{busy === "settings" && spinner} Save</Button>
      </section>
      {choose && <ChooseDialog source={choose} onClose={() => setChoose(null)} onDone={() => { setChoose(null); onNotice({ tone: "success", text: "Location connected." }); void load(); onChanged(); }} />}
      {adding && <AddSource onClose={() => setAdding(false)} onDone={() => { setAdding(false); onNotice({ tone: "success", text: "Source added." }); void load(); }} />}
    </div>
  );
}

function ChooseDialog({ source, onClose, onDone }: { source: SourceDTO; onClose: () => void; onDone: () => void }) {
  const [locs, setLocs] = useState<Array<{ location_ref: string; name: string }> | null>(null);
  const [pick, setPick] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ locations: Array<{ location_ref: string; name: string }> }>(`/api/reputation/sources/${source.id}`).then((r) => setLocs(r.locations)).catch((e: unknown) => setError(errText(e, "Could not load locations.")));
  }, [source.id]);
  async function go() {
    setBusy(true);
    try {
      await api(`/api/reputation/sources/${source.id}`, { method: "POST", body: JSON.stringify({ action: "choose", location_ref: pick }) });
      onDone();
    } catch (e) {
      setError(errText(e, "Could not connect the location."));
      setBusy(false);
    }
  }
  return (
    <Dialog title="Choose a location" onClose={onClose}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {!locs ? (error ? null : <Loading label="Loading locations…" />) : (
        <div className="space-y-3">
          <Field label="Location"><Select value={pick} onChange={(e) => setPick(e.target.value)}><option value="">Choose</option>{locs.map((l) => <option key={l.location_ref} value={l.location_ref}>{l.name}</option>)}</Select></Field>
          <DialogFooter><Button variant="outline" touch onClick={onClose}>Cancel</Button><Button touch disabled={busy || !pick} onClick={() => void go()}>{busy && spinner} Connect</Button></DialogFooter>
        </div>
      )}
    </Dialog>
  );
}

function AddSource({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try {
      await api("/api/reputation/sources", { method: "POST", body: JSON.stringify({ kind: "manual", name: name.trim() }) });
      onDone();
    } catch (e) {
      setError(errText(e, "Could not add the source."));
      setBusy(false);
    }
  }
  return (
    <Dialog title="Add a review site by hand" onClose={onClose}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      <div className="space-y-3">
        <Field label="Name" required><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Trade directory" /></Field>
        <DialogFooter><Button variant="outline" touch onClick={onClose}>Cancel</Button><Button touch disabled={busy || !name.trim()} onClick={() => void go()}>{busy && spinner} Add</Button></DialogFooter>
      </div>
    </Dialog>
  );
}
