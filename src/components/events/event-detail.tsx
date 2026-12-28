"use client";

import { useOrigin } from "@/lib/use-origin";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Check, Copy, Download, ExternalLink, Loader2, Megaphone, Pencil, Plus, Send, Trash2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, type Tone } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { useDebouncedValue } from "@/components/ui/hooks";
import { api } from "@/components/finance/shared";
import { fmtMoney } from "@/lib/money/format";
import { cn } from "@/lib/utils";
import { EVENT_STATUS_LABEL, TICKET_STATUS_LABEL, eventLocationText, formatEventWhen, formatTicketCode, sparklinePoints } from "@/lib/ticketing/pure.shared";
import type { EventDTO, EventStatus, TicketDTO, TicketStatus, TicketTypeDTO } from "@/lib/ticketing/pure";
import type { SalesSummary } from "@/lib/ticketing/lifecycle";
import type { CheckinLinkDTO } from "@/lib/ticketing/checkin";
import { EventFormDialog } from "./event-form";
import { TicketTypeDialog } from "./ticket-type-dialog";

type Notice = { tone: "success" | "error"; text: string };
type Detail = { event: EventDTO; ticket_types: TicketTypeDTO[]; sales: SalesSummary; checkin_links: CheckinLinkDTO[]; org_slug: string | null };
type Tab = "overview" | "tickets" | "attendees" | "checkin" | "messages";

export const EVENT_TONE: Record<EventStatus, Tone> = { draft: "neutral", published: "success", cancelled: "danger", completed: "info" };
const TICKET_TONE: Record<TicketStatus, Tone> = { valid: "success", checked_in: "info", refunded: "warning", transferred: "neutral", void: "neutral" };

export function EventDetail({ id, onBack, notify }: { id: string; onBack: () => void; notify: (n: Notice) => void }) {
  const origin = useOrigin();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      setD(await api<Detail>(`/api/ticketing/events/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the event");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function setStatus(action: "publish" | "unpublish" | "cancel") {
    if (!d) return;
    let reason: string | undefined;
    if (action === "cancel") {
      const ok = await confirmDialog({ title: `Cancel ${d.event.title}?`, body: d.sales.sold > 0 ? `Every paid order is refunded in full through its payment provider, unpaid orders are voided, and ${d.sales.sold === 1 ? "the ticket holder is" : `all ${d.sales.sold} ticket holders are`} emailed. This cannot be undone.` : "No tickets have been sold, so nobody is charged or refunded. This cannot be undone.", confirmLabel: d.sales.sold > 0 ? "Cancel event and refund" : "Cancel event", cancelLabel: "Keep event", tone: "danger" });
      if (!ok) return;
      reason = window.prompt("Reason shown to attendees (optional)")?.slice(0, 500) || undefined;
    }
    setBusy(true);
    try {
      const r = await api<{ event?: EventDTO; refunded_minor?: number; failures?: unknown[] }>(`/api/ticketing/events/${id}/status`, { method: "POST", body: JSON.stringify({ action, ...(reason ? { reason } : {}) }) });
      notify({ tone: r.failures && r.failures.length > 0 ? "error" : "success", text: action === "publish" ? "Event published — tickets are on sale." : action === "unpublish" ? "Back to draft." : `Event cancelled. ${fmtMoney(r.refunded_minor ?? 0, d.event.currency)} refunded${r.failures?.length ? `; ${r.failures.length} order(s) need attention` : ""}.` });
      void load();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Could not update the event" });
    } finally {
      setBusy(false);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!d) return <Loading label="Loading event…" />;
  const e = d.event;
  const publicUrl = d.org_slug ? `${origin}/events/${d.org_slug}/${e.slug}` : null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Button variant="ghost" size="sm" touch onClick={onBack} className="-ms-2 mb-1"><ArrowLeft className="h-4 w-4" aria-hidden /> All events</Button>
          <h2 className="flex flex-wrap items-center gap-2 text-xl font-semibold">{e.title} <Pill tone={EVENT_TONE[e.status]}>{EVENT_STATUS_LABEL[e.status]}</Pill>{e.visibility === "unlisted" && <Pill tone="violet">Unlisted</Pill>}</h2>
          <p className="text-sm text-muted-foreground">{formatEventWhen(e)} · {eventLocationText(e)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {publicUrl && e.status !== "draft" && <a href={publicUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium hover:bg-secondary/60 sm:h-9"><ExternalLink className="h-4 w-4" aria-hidden /> Public page</a>}
          {(e.status === "draft" || e.status === "published") && <Button variant="outline" touch onClick={() => setEditing(true)}><Pencil className="h-4 w-4" aria-hidden /> Edit</Button>}
          {e.status === "draft" && <Button data-creates touch disabled={busy} onClick={() => void setStatus("publish")}>Publish</Button>}
          {e.status === "published" && d.sales.sold === 0 && d.sales.held === 0 && <Button variant="outline" touch disabled={busy} onClick={() => void setStatus("unpublish")}>Unpublish</Button>}
          {(e.status === "draft" || e.status === "published") && <Button variant="outline" touch disabled={busy} className="text-destructive" onClick={() => void setStatus("cancel")}>Cancel event</Button>}
        </div>
      </div>
      <Tabs id="ev-tabs" label="Event" value={tab} onChange={setTab} className="w-fit max-w-full overflow-x-auto" tabs={[{ id: "overview", label: "Sales" }, { id: "tickets", label: "Ticket types" }, { id: "attendees", label: "Attendees" }, { id: "checkin", label: "Check-in" }, { id: "messages", label: "Messages" }]} />
      <TabPanel id="ev-tabs" value="overview" className={cn(tab !== "overview" && "hidden")}>{tab === "overview" && <SalesPanel d={d} publicUrl={publicUrl} />}</TabPanel>
      <TabPanel id="ev-tabs" value="tickets" className={cn(tab !== "tickets" && "hidden")}>{tab === "tickets" && <TypesPanel d={d} reload={load} notify={notify} />}</TabPanel>
      <TabPanel id="ev-tabs" value="attendees" className={cn(tab !== "attendees" && "hidden")}>{tab === "attendees" && <AttendeesPanel d={d} notify={notify} />}</TabPanel>
      <TabPanel id="ev-tabs" value="checkin" className={cn(tab !== "checkin" && "hidden")}>{tab === "checkin" && <CheckinPanel d={d} reload={load} notify={notify} />}</TabPanel>
      <TabPanel id="ev-tabs" value="messages" className={cn(tab !== "messages" && "hidden")}>{tab === "messages" && <MessagesPanel d={d} notify={notify} />}</TabPanel>
      {editing && <EventFormDialog event={e} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); notify({ tone: "success", text: "Event saved." }); void load(); }} />}
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums">{value}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

function SalesPanel({ d, publicUrl }: { d: Detail; publicUrl: string | null }) {
  const s = d.sales;
  const [copied, setCopied] = useState(false);
  const values = s.series.map((x) => x.n);
  const last7 = values.slice(-7).reduce((a, b) => a + b, 0);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Net revenue" value={fmtMoney(s.revenue_minor, s.currency)} sub={s.refunded_minor > 0 ? `${fmtMoney(s.refunded_minor, s.currency)} refunded` : undefined} />
        <Stat label="Tickets sold" value={String(s.sold)} sub={s.capacity ? `of ${s.capacity}` : undefined} />
        <Stat label="Remaining" value={s.remaining === null ? "Unlimited" : String(s.remaining)} sub={s.held > 0 ? `${s.held} in carts` : undefined} />
        <Stat label="Checked in" value={String(s.checked_in)} sub={s.sold > 0 ? `${Math.round((s.checked_in / s.sold) * 100)}%` : undefined} />
        <div className="col-span-2 rounded-lg border border-border bg-card p-3 lg:col-span-1">
          <p className="text-xs text-muted-foreground">Last 30 days</p>
          <svg viewBox="0 0 120 28" className="mt-2 h-8 w-full text-primary" role="img" aria-label={`Tickets per day over 30 days; ${last7} in the last 7 days`} preserveAspectRatio="none">
            <polyline points={sparklinePoints(values)} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </svg>
          <p className="text-xs text-muted-foreground">{last7} in the last 7 days</p>
        </div>
      </div>
      {s.pending_orders > 0 && <p className="text-xs text-muted-foreground">{s.pending_orders} order{s.pending_orders === 1 ? "" : "s"} awaiting payment (seats held until they pay or the hold expires).</p>}
      <TableScroller label="Sales by ticket type">
        <table className="w-full text-sm">
          <thead className={THEAD}><tr><th scope="col" className={TH}>Ticket type</th><th scope="col" className={cn(TH, "text-end")}>Sold</th><th scope="col" className={cn(TH, "text-end")}>Remaining</th><th scope="col" className={cn(TH, "text-end")}>Ticket revenue</th></tr></thead>
          <tbody className="divide-y divide-border">
            {s.by_type.map((t) => (
              <tr key={t.id} className={cn(!t.active && "opacity-60")}>
                <td className="px-3 py-2">{t.name}</td>
                <td className="px-3 py-2 text-end tabular-nums">{t.sold}{t.quantity !== null ? ` / ${t.quantity}` : ""}</td>
                <td className="px-3 py-2 text-end tabular-nums">{t.remaining === null ? "—" : t.remaining}</td>
                <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(t.revenue_minor, s.currency)}</td>
              </tr>
            ))}
            {s.by_type.length === 0 && <tr><td colSpan={4} className="px-3 py-4 text-center text-muted-foreground">No ticket types yet.</td></tr>}
          </tbody>
        </table>
      </TableScroller>
      {publicUrl && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Public link:</span>
          <code className="min-w-0 break-all rounded bg-secondary px-1.5 py-0.5 text-xs">{publicUrl}</code>
          <Button variant="outline" size="sm" touch aria-label="Copy public link" onClick={() => void navigator.clipboard.writeText(publicUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined)}>
            {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      )}
    </div>
  );
}

function TypesPanel({ d, reload, notify }: { d: Detail; reload: () => Promise<void>; notify: (n: Notice) => void }) {
  const [editing, setEditing] = useState<TicketTypeDTO | "new" | null>(null);
  const locked = d.event.status === "cancelled" || d.event.status === "completed";
  async function remove(t: TicketTypeDTO) {
    const ok = await confirmDialog({ title: `Remove "${t.name}"?`, body: t.sold > 0 ? "It has sales, so it will be switched off instead (existing tickets stay valid)." : "It has no sales and will be deleted.", confirmLabel: "Remove", tone: "danger" });
    if (!ok) return;
    try {
      const r = await api<{ outcome: string }>(`/api/ticketing/events/${d.event.id}/ticket-types/${t.id}`, { method: "DELETE" });
      notify({ tone: "success", text: r.outcome === "deleted" ? "Ticket type deleted." : "Ticket type switched off." });
      void reload();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Could not remove" });
    }
  }
  return (
    <div className="space-y-3">
      {!locked && <div className="flex justify-end"><Button touch onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> New ticket type</Button></div>}
      {d.ticket_types.length === 0 ? (
        <Empty title="No ticket types" text="Add at least one (free, paid, early-bird or pay-what-you-want) before publishing." action={!locked ? <Button data-creates touch onClick={() => setEditing("new")}>Add a ticket type</Button> : undefined} />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {d.ticket_types.map((t) => (
            <li key={t.id} className={cn("rounded-lg border border-border bg-card p-4", !t.active && "opacity-60")}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate font-semibold">{t.name}</h3>
                  <p className="text-sm tabular-nums">{t.pricing === "pwyw" ? `Pay what you want (suggested ${fmtMoney(t.price_minor, t.currency)})` : t.price_minor === 0 ? "Free" : fmtMoney(t.price_minor, t.currency)}</p>
                </div>
                <div className="flex flex-wrap justify-end gap-1">
                  {!t.active && <Pill tone="neutral">Off</Pill>}
                  {t.hidden && <Pill tone="violet">Access code</Pill>}
                  {t.tier_group && <Pill tone="info">Tier {t.tier_rank + 1} · {t.tier_group}</Pill>}
                </div>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {t.sold} sold{t.quantity !== null ? ` of ${t.quantity} · ${t.remaining ?? 0} left` : ""} · {t.min_per_order}–{t.max_per_order} per order
                {t.sales_end ? ` · sales end ${new Date(t.sales_end).toLocaleDateString()}` : ""}
              </p>
              {!locked && (
                <div className="mt-3 flex gap-2">
                  <Button variant="outline" size="sm" touch onClick={() => setEditing(t)}>Edit</Button>
                  <Button variant="outline" size="sm" touch onClick={() => void remove(t)} aria-label={`Remove ${t.name}`}><Trash2 className="h-4 w-4" aria-hidden /></Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {editing && <TicketTypeDialog eventId={d.event.id} currency={d.event.currency} timezone={d.event.timezone} type={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); notify({ tone: "success", text: "Ticket type saved." }); void reload(); }} />}
    </div>
  );
}

function AttendeesPanel({ d, notify }: { d: Detail; notify: (n: Notice) => void }) {
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 300);
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<TicketDTO[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const base = `/api/ticketing/events/${d.event.id}/attendees`;
  const params = useCallback((extra: Record<string, string> = {}) => new URLSearchParams({ ...(dq.trim() ? { q: dq.trim() } : {}), ...(status ? { status } : {}), ...extra }).toString(), [dq, status]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ attendees: TicketDTO[]; next_cursor: string | null }>(`${base}?${params()}`);
      setRows(r.attendees);
      setCursor(r.next_cursor);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load attendees");
    }
  }, [base, params]);
  useEffect(() => {
    void load();
  }, [load]);

  async function more() {
    if (!cursor) return;
    const r = await api<{ attendees: TicketDTO[]; next_cursor: string | null }>(`${base}?${params({ cursor })}`).catch(() => null);
    if (!r) return;
    setRows((x) => [...(x ?? []), ...r.attendees]);
    setCursor(r.next_cursor);
  }

  async function act(t: TicketDTO, action: "refund" | "undo_checkin" | "resend") {
    if (action === "refund") {
      const ok = await confirmDialog({ title: `Refund ${t.holder_name}'s ticket?`, body: "Their share of the order is refunded through the original payment method, the ticket stops working and the seat goes back on sale.", confirmLabel: "Refund", tone: "danger" });
      if (!ok) return;
    }
    setBusyId(t.id);
    try {
      await api(`/api/ticketing/tickets/${t.id}`, { method: "POST", body: JSON.stringify({ action }) });
      notify({ tone: "success", text: action === "refund" ? "Ticket refunded." : action === "resend" ? "Ticket link re-sent." : "Check-in undone." });
      void load();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Action failed" });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <SearchField value={q} onChange={setQ} label="Search attendees" placeholder="Name, email or code" className="min-w-[12rem] flex-1" />
        <Field label="Status" className="w-40">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All live</option>
            {(Object.keys(TICKET_STATUS_LABEL) as TicketStatus[]).map((s) => <option key={s} value={s}>{TICKET_STATUS_LABEL[s]}</option>)}
          </Select>
        </Field>
        <a href={`${base}?${params({ format: "csv" })}`} className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium hover:bg-secondary/60 sm:h-9"><Download className="h-4 w-4" aria-hidden /> Export CSV</a>
      </div>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !rows ? (
        <Loading label="Loading attendees…" />
      ) : rows.length === 0 ? (
        <Empty icon={<Users className="h-5 w-5" aria-hidden />} title="No attendees yet" text="Tickets appear here as soon as orders are paid." />
      ) : (
        <TableScroller label="Attendees">
          <table className="w-full text-sm">
            <thead className={THEAD}><tr><th scope="col" className={TH}>Holder</th><th scope="col" className={TH}>Ticket</th><th scope="col" className={TH}>Code</th><th scope="col" className={TH}>Status</th><th scope="col" className={cn(TH, "text-end")}>Actions</th></tr></thead>
            <tbody className="divide-y divide-border">
              {rows.map((t) => (
                <tr key={t.id}>
                  <td className="px-3 py-2"><p className="font-medium">{t.holder_name}</p><p className="text-xs text-muted-foreground">{t.holder_email}</p></td>
                  <td className="px-3 py-2">{t.ticket_type_name ?? "—"}<p className="text-xs text-muted-foreground tabular-nums">{t.price_minor > 0 ? fmtMoney(t.price_minor, t.currency) : "Free"}</p></td>
                  <td className="px-3 py-2 font-mono text-xs">{formatTicketCode(t.code)}</td>
                  <td className="px-3 py-2"><Pill tone={TICKET_TONE[t.status]}>{TICKET_STATUS_LABEL[t.status]}</Pill>{t.checked_in_at && <p className="mt-0.5 text-xs text-muted-foreground">{new Date(t.checked_in_at).toLocaleTimeString()}{t.checked_in_gate ? ` · ${t.checked_in_gate}` : ""}</p>}</td>
                  <td className="px-3 py-2 text-end">
                    <div className="flex justify-end gap-1">
                      {(t.status === "valid" || t.status === "checked_in") && <Button variant="outline" size="sm" touch disabled={busyId === t.id} onClick={() => void act(t, "resend")} aria-label={`Resend ticket to ${t.holder_name}`}><Send className="h-4 w-4" aria-hidden /></Button>}
                      {t.status === "checked_in" && <Button variant="outline" size="sm" touch disabled={busyId === t.id} onClick={() => void act(t, "undo_checkin")}>Undo check-in</Button>}
                      {(t.status === "valid" || t.status === "checked_in") && <Button variant="outline" size="sm" touch disabled={busyId === t.id} onClick={() => void act(t, "refund")}>Refund</Button>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
      {cursor && <div className="flex justify-center"><Button variant="outline" touch onClick={() => void more()}>Load more</Button></div>}
    </div>
  );
}

function CheckinPanel({ d, reload, notify }: { d: Detail; reload: () => Promise<void>; notify: (n: Notice) => void }) {
  const [label, setLabel] = useState("");
  const [gate, setGate] = useState("");
  const [created, setCreated] = useState<{ url: string; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ url: string; link: CheckinLinkDTO }>(`/api/ticketing/events/${d.event.id}/checkin-links`, { method: "POST", body: JSON.stringify({ label: label.trim(), ...(gate.trim() ? { gate: gate.trim() } : {}) }) });
      setCreated({ url: r.url, label: r.link.label });
      setLabel("");
      setGate("");
      void reload();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not create the link" });
    } finally {
      setBusy(false);
    }
  }
  async function revoke(l: CheckinLinkDTO) {
    const ok = await confirmDialog({ title: `Revoke "${l.label}"?`, body: "Anyone using this link at the door is locked out immediately.", confirmLabel: "Revoke", tone: "danger" });
    if (!ok) return;
    try {
      await api(`/api/ticketing/events/${d.event.id}/checkin-links`, { method: "DELETE", body: JSON.stringify({ link_id: l.id }) });
      void reload();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not revoke" });
    }
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Door staff open a check-in link on their phone — no account needed. They scan QR codes with the camera (supported browsers) or type codes, see duplicates instantly, and keep working offline; scans sync when the connection returns.</p>
      {created && (
        <Banner tone="success" onDismiss={() => setCreated(null)}>
          Link for <strong>{created.label}</strong> (shown once — copy it now): <code className="break-all">{created.url}</code>
          <Button variant="outline" size="sm" touch className="ms-2" onClick={() => void navigator.clipboard.writeText(created.url).catch(() => undefined)}><Copy className="h-4 w-4" aria-hidden /> Copy</Button>
        </Banner>
      )}
      {d.event.status !== "cancelled" && (
        <form onSubmit={create} className="flex flex-wrap items-end gap-2">
          <Field label="Label" required className="min-w-[10rem] flex-1"><Input value={label} onChange={(e) => setLabel(e.target.value)} required maxLength={120} placeholder="e.g. Front door — Sam" /></Field>
          <Field label="Gate" className="w-40"><Input value={gate} onChange={(e) => setGate(e.target.value)} maxLength={60} placeholder="Optional" /></Field>
          <Button type="submit" touch disabled={busy || !label.trim()}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Create door link</Button>
        </form>
      )}
      {d.checkin_links.length === 0 ? (
        <p className="text-sm text-muted-foreground">No door links yet.</p>
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {d.checkin_links.map((l) => (
            <li key={l.id} className={cn("flex flex-wrap items-center justify-between gap-2 p-3", l.revoked_at && "opacity-60")}>
              <div className="min-w-0">
                <p className="font-medium">{l.label}{l.gate ? ` · ${l.gate}` : ""}</p>
                <p className="text-xs text-muted-foreground">{l.revoked_at ? "Revoked" : l.last_used_at ? `Last used ${new Date(l.last_used_at).toLocaleString()}` : "Not used yet"}</p>
              </div>
              {!l.revoked_at && <Button variant="outline" size="sm" touch onClick={() => void revoke(l)}>Revoke</Button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function MessagesPanel({ d, notify }: { d: Detail; notify: (n: Notice) => void }) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [incl, setIncl] = useState(true);
  const [busy, setBusy] = useState(false);
  async function send(e: React.FormEvent) {
    e.preventDefault();
    const ok = await confirmDialog({ title: "Email every ticket holder?", body: `“${subject.trim()}” goes to ${d.sales.sold} ticket holder${d.sales.sold === 1 ? "" : "s"} (one email per address). Use this for event logistics only.`, confirmLabel: "Send" });
    if (!ok) return;
    setBusy(true);
    try {
      const r = await api<{ sent: number }>(`/api/ticketing/events/${d.event.id}/message`, { method: "POST", body: JSON.stringify({ mode: "update", subject: subject.trim(), body: body.trim(), include_checked_in: incl }) });
      notify({ tone: "success", text: `Queued ${r.sent} email${r.sent === 1 ? "" : "s"}.` });
      setSubject("");
      setBody("");
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not send" });
    } finally {
      setBusy(false);
    }
  }
  async function audience() {
    setBusy(true);
    try {
      const r = await api<{ audience: { id: string; name: string; size: number | null } }>(`/api/ticketing/events/${d.event.id}/message`, { method: "POST", body: JSON.stringify({ mode: "audience" }) });
      notify({ tone: "success", text: `Audience "${r.audience.name}" created${r.audience.size !== null ? ` with ${r.audience.size} consenting contact${r.audience.size === 1 ? "" : "s"}` : ""}. Open Marketing to send a campaign.` });
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not create the audience" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <form onSubmit={send} className="space-y-3 rounded-lg border border-border bg-card p-4">
        <h3 className="font-semibold">Event update</h3>
        <p className="text-xs text-muted-foreground">Logistics about the event they bought (time or venue changes, what to bring). Goes to every ticket holder.</p>
        <Field label="Subject" required><Input value={subject} onChange={(e) => setSubject(e.target.value)} required maxLength={200} /></Field>
        <Field label="Message" required><Textarea value={body} onChange={(e) => setBody(e.target.value)} required rows={6} maxLength={10_000} /></Field>
        <Checkbox checked={incl} onChange={(e) => setIncl(e.target.checked)} label="Include people already checked in" />
        <div className="flex justify-end"><Button type="submit" touch disabled={busy || !subject.trim() || !body.trim()}><Send className="h-4 w-4" aria-hidden /> Send update</Button></div>
      </form>
      <div className="space-y-3 rounded-lg border border-border bg-card p-4">
        <h3 className="font-semibold">Promotions via Marketing</h3>
        <p className="text-sm text-muted-foreground">Create a Marketing audience of this event&apos;s attendees who gave marketing-email consent. Campaigns to it still honour opt-outs and erasure requests.</p>
        <Button variant="outline" touch disabled={busy} onClick={() => void audience()}><Megaphone className="h-4 w-4" aria-hidden /> Create attendee audience</Button>
      </div>
    </div>
  );
}
