"use client";

import { useEffect, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { api } from "@/components/finance/shared";
import { EVENT_KIND_LABEL, EVENT_KINDS, utcToZonedInput, zonedInputToUtc } from "@/lib/ticketing/pure.shared";
import type { AgendaItem, EventDTO, Question } from "@/lib/ticketing/pure";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

/** Event builder: details, place/online, schedule, capacity, organiser, agenda, per-attendee questions. */

const COMMON_TZ = ["UTC", "Europe/London", "Europe/Paris", "Europe/Berlin", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Sao_Paulo", "Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Asia/Tokyo", "Asia/Jakarta", "Australia/Sydney", "Africa/Lagos"];

function browserTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

type AgendaRow = { title: string; start: string; end: string; speaker: string; description: string };
type QuestionRow = { id: string; label: string; type: Question["type"]; required: boolean; options: string };

export function EventFormDialog({ event, onClose, onSaved }: { event: EventDTO | null; onClose: () => void; onSaved: (e: EventDTO) => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const tz0 = event?.timezone ?? browserTz();
  const [title, setTitle] = useState(event?.title ?? "");
  const [slug, setSlug] = useState(event?.slug ?? "");
  const [kind, setKind] = useState<string>(event?.kind ?? "meetup");
  const [summary, setSummary] = useState(event?.summary ?? "");
  const [desc, setDesc] = useState(event?.description_md ?? "");
  const [cover, setCover] = useState(event?.cover_url ?? "");
  const [loc, setLoc] = useState<string>(event?.location_kind ?? "venue");
  const [venue, setVenue] = useState(event?.venue_name ?? "");
  const [address, setAddress] = useState(event?.venue_address ?? "");
  const [mapUrl, setMapUrl] = useState(event?.map_url ?? "");
  const [onlineUrl, setOnlineUrl] = useState(event?.online_url ?? "");
  const [tz, setTz] = useState(tz0);
  const [starts, setStarts] = useState(event ? utcToZonedInput(event.starts_at, tz0) : "");
  const [ends, setEnds] = useState(event ? utcToZonedInput(event.ends_at, tz0) : "");
  const [capacity, setCapacity] = useState(event?.capacity ? String(event.capacity) : "");
  const [currency, setCurrency] = useState(event?.currency ?? workspaceCurrency);
  const [visibility, setVisibility] = useState<string>(event?.visibility ?? "public");
  const [orgName, setOrgName] = useState(event?.organiser_name ?? "");
  const [orgEmail, setOrgEmail] = useState(event?.organiser_email ?? "");
  const [orgPhone, setOrgPhone] = useState(event?.organiser_phone ?? "");
  const [refund, setRefund] = useState(event?.refund_policy ?? "");
  const [holdMin, setHoldMin] = useState(event?.hold_minutes ? String(event.hold_minutes) : "");
  const [surveyId, setSurveyId] = useState(event?.survey_id ?? "");
  const [surveys, setSurveys] = useState<Array<{ id: string; name: string; active: boolean }>>([]);
  const [agenda, setAgenda] = useState<AgendaRow[]>(() => (event?.agenda ?? []).map((a: AgendaItem) => ({ title: a.title, start: a.starts_at ? utcToZonedInput(a.starts_at, tz0) : "", end: a.ends_at ? utcToZonedInput(a.ends_at, tz0) : "", speaker: a.speaker ?? "", description: a.description ?? "" })));
  const [questions, setQuestions] = useState<QuestionRow[]>(() => (event?.questions ?? []).map((q) => ({ id: q.id, label: q.label, type: q.type, required: q.required, options: (q.options ?? []).join(", ") })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = Boolean(event && event.status !== "draft");

  useEffect(() => {
    api<{ surveys: Array<{ id: string; name: string; active: boolean }> }>("/api/engagement/surveys").then((r) => setSurveys(r.surveys.filter((s) => s.active))).catch(() => undefined);
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const s = zonedInputToUtc(starts, tz);
    const en = zonedInputToUtc(ends, tz);
    if (!s || !en) return setError("Enter a start and end date and time.");
    setBusy(true);
    const body: Record<string, unknown> = {
      title: title.trim(),
      summary: summary.trim() || null,
      description_md: desc.trim() || null,
      kind,
      cover_url: cover.trim() || null,
      location_kind: loc,
      venue_name: venue.trim() || null,
      venue_address: address.trim() || null,
      map_url: mapUrl.trim() || null,
      online_url: onlineUrl.trim() || null,
      timezone: tz,
      starts_at: s,
      ends_at: en,
      visibility,
      capacity: capacity.trim() ? Math.max(1, Number(capacity) || 1) : null,
      organiser_name: orgName.trim() || null,
      organiser_email: orgEmail.trim() || null,
      organiser_phone: orgPhone.trim() || null,
      refund_policy: refund.trim() || null,
      hold_minutes: holdMin.trim() ? Math.min(60, Math.max(2, Number(holdMin) || 10)) : null,
      survey_id: surveyId || null,
      agenda: agenda.filter((a) => a.title.trim()).map((a) => ({ title: a.title.trim(), starts_at: a.start ? zonedInputToUtc(a.start, tz) : null, ends_at: a.end ? zonedInputToUtc(a.end, tz) : null, speaker: a.speaker.trim() || null, description: a.description.trim() || null })),
      questions: questions.filter((q) => q.label.trim()).map((q, i) => ({ id: q.id.trim() || `q${i + 1}`, label: q.label.trim(), type: q.type, required: q.required, ...(q.type === "select" ? { options: q.options.split(",").map((o) => o.trim()).filter(Boolean) } : {}) })),
    };
    if (!event || event.status === "draft") body.currency = currency.trim().toUpperCase();
    if (slug.trim() && (!event || (event.status === "draft" && slug.trim() !== event.slug))) body.slug = slug.trim().toLowerCase();
    try {
      const r = event ? await api<{ event: EventDTO }>(`/api/ticketing/events/${event.id}`, { method: "PATCH", body: JSON.stringify(body) }) : await api<{ event: EventDTO }>("/api/ticketing/events", { method: "POST", body: JSON.stringify(body) });
      onSaved(r.event);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={event ? `Edit ${event.title}` : "New event"} description="Details, place, schedule and what you ask each attendee." onClose={onClose} size="xl">
      <form onSubmit={save} className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Title" required className="sm:col-span-2"><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} /></Field>
          <Field label="Type">
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>{EVENT_KINDS.map((k) => <option key={k} value={k}>{EVENT_KIND_LABEL[k]}</option>)}</Select>
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Link name" hint={locked ? "Fixed once published." : "Optional; generated from the title."}><Input value={slug} onChange={(e) => setSlug(e.target.value)} disabled={locked} maxLength={64} /></Field>
          <Field label="One-line summary"><Input value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={300} /></Field>
        </div>
        <Field label="Description" hint="Markdown: **bold**, lists, links."><Textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={5} maxLength={20_000} /></Field>
        <Field label="Cover image URL"><Input type="url" value={cover} onChange={(e) => setCover(e.target.value)} maxLength={2000} placeholder="https://…" /></Field>

        <fieldset className="space-y-3 rounded-lg border border-border p-3">
          <legend className="px-1 text-xs font-medium">When</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Starts" required><Input type="datetime-local" value={starts} onChange={(e) => setStarts(e.target.value)} required /></Field>
            <Field label="Ends" required><Input type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} required /></Field>
            <Field label="Time zone">
              <Select value={tz} onChange={(e) => setTz(e.target.value)}>{[...new Set([tz, ...COMMON_TZ])].map((z) => <option key={z} value={z}>{z}</option>)}</Select>
            </Field>
          </div>
        </fieldset>

        <fieldset className="space-y-3 rounded-lg border border-border p-3">
          <legend className="px-1 text-xs font-medium">Where</legend>
          <Field label="Format" className="max-w-xs">
            <Select value={loc} onChange={(e) => setLoc(e.target.value)}><option value="venue">In person</option><option value="online">Online</option><option value="hybrid">Hybrid</option></Select>
          </Field>
          {loc !== "online" && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Venue"><Input value={venue} onChange={(e) => setVenue(e.target.value)} maxLength={200} /></Field>
              <Field label="Address"><Input value={address} onChange={(e) => setAddress(e.target.value)} maxLength={500} /></Field>
              <Field label="Map link"><Input type="url" value={mapUrl} onChange={(e) => setMapUrl(e.target.value)} maxLength={2000} /></Field>
            </div>
          )}
          {loc !== "venue" && <Field label="Join URL" hint="Shown only to ticket holders, never on the public page." required><Input type="url" value={onlineUrl} onChange={(e) => setOnlineUrl(e.target.value)} maxLength={2000} /></Field>}
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Capacity" hint="Blank = ticket quantities only"><Input type="number" min={1} value={capacity} onChange={(e) => setCapacity(e.target.value)} /></Field>
          <Field label="Currency"><Input value={currency} onChange={(e) => setCurrency(e.target.value)} maxLength={3} disabled={locked} /></Field>
          <Field label="Listing">
            <Select value={visibility} onChange={(e) => setVisibility(e.target.value)}><option value="public">Public (listed)</option><option value="unlisted">Unlisted (link only)</option></Select>
          </Field>
          <Field label="Checkout time (minutes)" hint="How long seats are saved while someone pays. Usually 10."><Input type="number" min={2} max={60} value={holdMin} onChange={(e) => setHoldMin(e.target.value)} /></Field>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Organiser"><Input value={orgName} onChange={(e) => setOrgName(e.target.value)} maxLength={200} /></Field>
          <Field label="Organiser email"><Input type="email" value={orgEmail} onChange={(e) => setOrgEmail(e.target.value)} maxLength={320} /></Field>
          <Field label="Organiser phone"><Input type="tel" value={orgPhone} onChange={(e) => setOrgPhone(e.target.value)} maxLength={40} /></Field>
        </div>
        <Field label="Refund policy"><Textarea value={refund} onChange={(e) => setRefund(e.target.value)} rows={2} maxLength={4000} /></Field>
        <Field label="Post-event survey" hint="Sent to attendees after the event ends (Engagement → Surveys).">
          <Select value={surveyId} onChange={(e) => setSurveyId(e.target.value)}><option value="">None</option>{surveys.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
        </Field>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">Agenda (optional)</legend>
          {agenda.map((a, i) => (
            <div key={i} className="grid gap-2 rounded-md border border-border p-2 sm:grid-cols-[1fr_9rem_9rem_1fr_auto]">
              <Input aria-label={`Session ${i + 1} title`} placeholder="Session title" value={a.title} onChange={(e) => setAgenda((l) => l.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} maxLength={200} />
              <Input aria-label={`Session ${i + 1} start`} type="datetime-local" value={a.start} onChange={(e) => setAgenda((l) => l.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} />
              <Input aria-label={`Session ${i + 1} end`} type="datetime-local" value={a.end} onChange={(e) => setAgenda((l) => l.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} />
              <Input aria-label={`Session ${i + 1} speaker`} placeholder="Speaker" value={a.speaker} onChange={(e) => setAgenda((l) => l.map((x, j) => (j === i ? { ...x, speaker: e.target.value } : x)))} maxLength={200} />
              <Button type="button" variant="outline" size="icon" touch aria-label={`Remove session ${i + 1}`} onClick={() => setAgenda((l) => l.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" aria-hidden /></Button>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" touch onClick={() => setAgenda((l) => [...l, { title: "", start: "", end: "", speaker: "", description: "" }])}><Plus className="h-4 w-4" aria-hidden /> Add session</Button>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">Questions for each attendee (optional)</legend>
          {questions.map((q, i) => (
            <div key={i} className="grid gap-2 rounded-md border border-border p-2 sm:grid-cols-[1fr_8rem_1fr_auto_auto] sm:items-center">
              <Input aria-label={`Question ${i + 1}`} placeholder="e.g. Dietary needs" value={q.label} onChange={(e) => setQuestions((l) => l.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} maxLength={200} />
              <Select aria-label={`Question ${i + 1} type`} value={q.type} onChange={(e) => setQuestions((l) => l.map((x, j) => (j === i ? { ...x, type: e.target.value as Question["type"] } : x)))}>
                <option value="text">Text</option><option value="select">Choice</option><option value="checkbox">Tick box</option>
              </Select>
              <Input aria-label={`Question ${i + 1} choices`} placeholder={q.type === "select" ? "Choices, comma separated" : "—"} disabled={q.type !== "select"} value={q.options} onChange={(e) => setQuestions((l) => l.map((x, j) => (j === i ? { ...x, options: e.target.value } : x)))} maxLength={1000} />
              <Checkbox checked={q.required} onChange={(e) => setQuestions((l) => l.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)))} label="Required" />
              <Button type="button" variant="outline" size="icon" touch aria-label={`Remove question ${i + 1}`} onClick={() => setQuestions((l) => l.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" aria-hidden /></Button>
            </div>
          ))}
          <Button type="button" variant="outline" size="sm" touch onClick={() => setQuestions((l) => [...l, { id: `q${Date.now().toString(36)}`, label: "", type: "text", required: false, options: "" }])}><Plus className="h-4 w-4" aria-hidden /> Add question</Button>
        </fieldset>

        <DialogFooter>
          <Button type="button" variant="ghost" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {event ? "Save" : "Create draft"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
