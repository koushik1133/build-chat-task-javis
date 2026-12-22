"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, LocateFixed, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { jsonFetch } from "@/components/workforce/shared";
import type { ClockSite, LocationMode } from "@/lib/timeclock/pure";
import type { Notify } from "./time-clock-page";

interface Settings {
  crew_pin_required: boolean;
  location_mode: LocationMode;
  location_notice: string;
  sites: ClockSite[];
  paid_breaks: boolean;
  max_shift_hours: number;
}

export function SettingsTab({ notify }: { notify: Notify }) {
  const [s, setS] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setError(null);
    try {
      setS((await jsonFetch<{ settings: Settings }>("/api/time-clock/settings", { fallback: "Could not load settings" })).settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load settings");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!s) return;
    setBusy(true);
    try {
      setS((await jsonFetch<{ settings: Settings }>("/api/time-clock/settings", { method: "PATCH", body: JSON.stringify(s), fallback: "Could not save settings" })).settings);
      notify("success", "Settings saved.");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Could not save settings");
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!s) return <SkeletonList count={4} itemClassName="h-14" label="Loading settings…" />;
  const set = (patch: Partial<Settings>) => setS({ ...s, ...patch });
  const setSite = (i: number, patch: Partial<ClockSite>) => set({ sites: s.sites.map((x, k) => (k === i ? { ...x, ...patch } : x)) });

  function hereFor(i: number) {
    navigator.geolocation?.getCurrentPosition(
      (p) => setSite(i, { lat: Math.round(p.coords.latitude * 1e5) / 1e5, lng: Math.round(p.coords.longitude * 1e5) / 1e5 }),
      () => notify("error", "Your device did not share a location.")
    );
  }

  return (
    <form onSubmit={(e) => void save(e)} className="max-w-2xl space-y-6">
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Clocking in</h2>
        <div className="flex flex-col items-start gap-1.5">
          <Checkbox label="Ask for the PIN on crew links too" checked={s.crew_pin_required} onChange={(e) => set({ crew_pin_required: e.target.checked })} />
          <Checkbox label="Breaks are paid (new breaks only)" checked={s.paid_breaks} onChange={(e) => set({ paid_breaks: e.target.checked })} />
        </div>
        <Field label="Longest shift (hours)" hint="Someone still clocked in after this is flagged to you. Their hours are never filled in for them."><Input type="number" min={4} max={24} value={s.max_shift_hours} onChange={(e) => set({ max_shift_hours: Number(e.target.value) })} /></Field>
      </section>
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Location check</h2>
        <Field label="When people clock in on their own device" hint="Only the result is saved: at a site or not, and roughly how far. Coordinates are not stored. Kiosks are never checked.">
          <Select value={s.location_mode} onChange={(e) => set({ location_mode: e.target.value as LocationMode })}>
            <option value="off">Do not check</option>
            <option value="flag">Check and note the result</option>
            <option value="require">Only allow clocking in at a site</option>
          </Select>
        </Field>
        {s.location_mode !== "off" && (
          <>
            <Field label="Notice shown before sharing" hint="People must agree to this text first. Changing it asks everyone again."><Textarea rows={4} maxLength={1000} value={s.location_notice} onChange={(e) => set({ location_notice: e.target.value })} /></Field>
            <fieldset className="space-y-3">
              <legend className="text-sm font-medium">Work sites</legend>
              {s.sites.map((x, i) => (
                <div key={i} className="grid grid-cols-2 gap-2 rounded-lg border border-border p-3 sm:grid-cols-4">
                  <Field label="Name"><Input required maxLength={120} value={x.label} onChange={(e) => setSite(i, { label: e.target.value })} /></Field>
                  <Field label="Latitude"><Input type="number" step="any" min={-90} max={90} value={x.lat} onChange={(e) => setSite(i, { lat: Number(e.target.value) })} /></Field>
                  <Field label="Longitude"><Input type="number" step="any" min={-180} max={180} value={x.lng} onChange={(e) => setSite(i, { lng: Number(e.target.value) })} /></Field>
                  <Field label="Radius (m)"><Input type="number" min={25} max={50000} value={x.radius_m} onChange={(e) => setSite(i, { radius_m: Math.round(Number(e.target.value)) })} /></Field>
                  <div className="col-span-2 flex gap-2 sm:col-span-4">
                    <Button type="button" size="sm" variant="outline" touch onClick={() => hereFor(i)}><LocateFixed className="h-4 w-4" aria-hidden /> Use where I am</Button>
                    <Button type="button" size="sm" variant="ghost" touch onClick={() => set({ sites: s.sites.filter((_, k) => k !== i) })}><Trash2 className="h-4 w-4" aria-hidden /> Remove</Button>
                  </div>
                </div>
              ))}
              <Button type="button" variant="outline" touch disabled={s.sites.length >= 50} onClick={() => set({ sites: [...s.sites, { label: `Site ${s.sites.length + 1}`, lat: 0, lng: 0, radius_m: 150 }] })}><Plus className="h-4 w-4" aria-hidden /> Add site</Button>
            </fieldset>
          </>
        )}
      </section>
      <Button type="submit" touch disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Save settings</Button>
    </form>
  );
}
