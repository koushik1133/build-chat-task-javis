"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, KeyRound, Loader2, MonitorSmartphone, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { jsonFetch } from "@/components/workforce/shared";
import type { Kiosk } from "@/lib/timeclock/kiosks";
import type { PinStatus } from "@/lib/timeclock/pins";
import type { Notify } from "./time-clock-page";

export function DevicesTab({ canEdit, notify }: { canEdit: boolean; notify: Notify }) {
  const [kiosks, setKiosks] = useState<Kiosk[] | null>(null);
  const [pins, setPins] = useState<PinStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [link, setLink] = useState<string | null>(null);
  const [pinFor, setPinFor] = useState<PinStatus | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [k, p] = await Promise.all([jsonFetch<{ kiosks: Kiosk[] }>("/api/time-clock/kiosks"), jsonFetch<{ pins: PinStatus[] }>("/api/time-clock/pins")]);
      setKiosks(k.kiosks);
      setPins(p.pins);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load kiosks");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function turnOff(k: Kiosk) {
    if (!(await confirmDialog({ title: `Turn off ${k.name}?`, body: "Its link stops working straight away. You can add a new kiosk at any time.", confirmLabel: "Turn off", tone: "danger" }))) return;
    try {
      await jsonFetch(`/api/time-clock/kiosks/${k.id}`, { method: "DELETE" });
      notify("success", "Kiosk turned off.");
      await load();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Could not turn the kiosk off");
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!kiosks || !pins) return <SkeletonList count={4} itemClassName="h-14" label="Loading kiosks and PINs…" />;
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section aria-labelledby="kiosks">
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 id="kiosks" className="text-sm font-semibold">Kiosks</h2>
          {canEdit && <Button size="sm" touch onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden /> Add kiosk</Button>}
        </div>
        {kiosks.length === 0 ? (
          <Empty icon={<MonitorSmartphone className="h-6 w-6" aria-hidden />} title="No kiosks yet" text="Open the kiosk link on a tablet at the entrance. People pick their name and type their PIN." />
        ) : (
          <ul className="space-y-2">
            {kiosks.map((k) => (
              <li key={k.id} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm">
                <span className="min-w-0"><span className="block truncate font-medium">{k.name}</span><span className="block text-xs text-muted-foreground">{k.site_label ? `${k.site_label} · ` : ""}{k.last_seen_at ? `Last used ${k.last_seen_at.slice(0, 10)}` : "Not used yet"}</span></span>
                {k.revoked_at ? <Pill tone="neutral">Off</Pill> : canEdit ? <Button size="sm" variant="outline" touch onClick={() => void turnOff(k)}>Turn off</Button> : <Pill tone="success">On</Pill>}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="pins">
        <h2 id="pins" className="mb-2 text-sm font-semibold">Clock PINs</h2>
        {pins.length === 0 ? (
          <Empty icon={<KeyRound className="h-6 w-6" aria-hidden />} title="No staff yet" text="Add people under Workforce, Staff first." />
        ) : (
          <ul className="space-y-2">
            {pins.map((p) => (
              <li key={p.staff_id} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-3 py-2 text-sm">
                <span className="min-w-0"><span className="block truncate font-medium">{p.name}</span>{p.role_title && <span className="block text-xs text-muted-foreground">{p.role_title}</span>}</span>
                <span className="flex items-center gap-2">
                  {p.locked ? <Pill tone="danger">Locked</Pill> : p.has_pin ? <Pill tone="success">Set</Pill> : <Pill tone="neutral">No PIN</Pill>}
                  {canEdit && <Button size="sm" variant="outline" touch onClick={() => setPinFor(p)}>{p.has_pin ? "Change" : "Set"}<span className="sr-only"> PIN for {p.name}</span></Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      {adding && <AddKiosk onClose={() => setAdding(false)} onAdded={(url) => { setAdding(false); setLink(url); void load(); }} />}
      {link && (
        <Dialog title="Kiosk link" description="Copy it now. It is shown only once, and anyone with it can open the clock-in screen." onClose={() => setLink(null)} size="sm">
          <div className="flex gap-2">
            <Input readOnly dir="ltr" value={link} aria-label="Kiosk link" onFocus={(e) => e.currentTarget.select()} />
            <Button variant="outline" touch onClick={() => void navigator.clipboard.writeText(link).then(() => notify("success", "Link copied."))}><Copy className="h-4 w-4" aria-hidden /> Copy</Button>
          </div>
          <DialogFooter><Button touch onClick={() => setLink(null)}>Done</Button></DialogFooter>
        </Dialog>
      )}
      {pinFor && <PinDialog person={pinFor} onClose={() => setPinFor(null)} onSaved={(text) => { setPinFor(null); notify("success", text); void load(); }} />}
    </div>
  );
}

function AddKiosk({ onClose, onAdded }: { onClose: () => void; onAdded: (url: string) => void }) {
  const [name, setName] = useState("");
  const [site, setSite] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      onAdded((await jsonFetch<{ url: string }>("/api/time-clock/kiosks", { method: "POST", body: JSON.stringify({ name: name.trim(), site_label: site.trim() || null }), fallback: "Could not add the kiosk" })).url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the kiosk");
      setBusy(false);
    }
  }
  return (
    <Dialog title="Add kiosk" onClose={onClose} size="sm">
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Name" required><Input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="Front desk" /></Field>
        <Field label="Site (optional)" hint="Shown on the screen and saved with each punch."><Input maxLength={120} value={site} onChange={(e) => setSite(e.target.value)} /></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !name.trim()}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Add</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function PinDialog({ person, onClose, onSaved }: { person: PinStatus; onClose: () => void; onSaved: (text: string) => void }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(value: string | null) {
    setBusy(true);
    setError(null);
    try {
      await jsonFetch("/api/time-clock/pins", { method: "PUT", body: JSON.stringify({ staff_id: person.staff_id, pin: value }), fallback: "Could not save the PIN" });
      onSaved(value === null ? "PIN removed." : "PIN saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the PIN");
      setBusy(false);
    }
  }
  return (
    <Dialog title={`PIN for ${person.name}`} description="4 to 6 digits. Saving a new PIN also unlocks a locked one." onClose={onClose} size="sm">
      <form onSubmit={(e) => { e.preventDefault(); void save(pin); }} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="New PIN" required><Input type="password" dir="ltr" inputMode="numeric" autoComplete="new-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} /></Field>
        <DialogFooter start={person.has_pin ? <Button type="button" variant="ghost" touch disabled={busy} onClick={() => void save(null)}>Remove PIN</Button> : undefined}>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || pin.length < 4}>Save</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
