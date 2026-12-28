"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { AttachmentPanel } from "@/components/attachments/attachment-panel";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Input, Select, Textarea } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { useFormat } from "@/components/i18n/provider";
import { SideDrawer } from "@/components/manufacturing/shared";
import type { DepositDTO, DepositEntryDTO } from "@/lib/property/deposits";
import type { InspectionDTO } from "@/lib/property/inspections";
import type { ApplicationDTO, LeaseDTO } from "@/lib/property/leasing";
import { CONDITIONS, FREQUENCIES, INSPECTION_KINDS, LATE_FEE_KINDS } from "@/lib/property/pure.shared";
import type { InspectionItemT, RentPeriod } from "@/lib/property/pure";
import type { ChargeDTO } from "@/lib/property/rent";
import type { UnitDTO } from "@/lib/property/store";
import { Facts, FormDialog, label, moneyText, opts, post, STATUS, useAction, useDay, useLoad, type FormField, type Notify } from "./shared";

interface LeaseDetail {
  lease: LeaseDTO;
  dates: { notice_by: string | null; days_to_end: number | null };
  charges: ChargeDTO[];
  deposit: DepositDTO | null;
  deposit_entries: DepositEntryDTO[];
  inspections: InspectionDTO[];
  schedule: RentPeriod[];
}

const today = () => new Date().toISOString().slice(0, 10);

function leaseFields(units: UnitDTO[], app?: ApplicationDTO): FormField[] {
  const unit = app ? units.find((u) => u.id === app.unit_id) : units[0];
  return [
    ...(app ? [] : [{ key: "unit_id", label: "Unit", type: "select", full: true, options: units.map((u) => ({ value: u.id, label: `${u.property_name}, ${u.name}` })) } satisfies FormField, { key: "contact_id", label: "Tenant", type: "contact", required: true } satisfies FormField]),
    { key: "start_date", label: "Starts", type: "date", required: true, initial: app?.move_in_date ?? today() },
    { key: "end_date", label: "Ends", type: "date", hint: "Leave empty for an open-ended lease" },
    { key: "frequency", label: "Rent is paid", type: "select", options: opts(FREQUENCIES), initial: "monthly" },
    { key: "rent_day", label: "Day of the month rent is due", type: "number", hint: "1 to 28. Empty = the start day." },
    { key: "rent_minor", label: "Rent", type: "money", initial: unit ? moneyText(unit.rent_minor, unit.currency) : "", hint: "Empty = the unit's rent" },
    { key: "deposit_minor", label: "Deposit", type: "money", initial: unit ? moneyText(unit.deposit_minor, unit.currency) : "" },
    { key: "late_fee_kind", label: "Late fee", type: "select", options: opts(LATE_FEE_KINDS), initial: "none" },
    { key: "late_fee_minor", label: "Fixed late fee", type: "money", initial: "0", when: (v) => v.late_fee_kind === "fixed" },
    { key: "late_fee_bp", label: "Late fee (% of what is owed)", type: "percent", initial: "0", when: (v) => v.late_fee_kind === "percent" },
    { key: "late_grace_days", label: "Days before a late fee", type: "number", initial: "5", when: (v) => v.late_fee_kind !== "none" },
    { key: "notice_days", label: "Notice period (days)", type: "number", initial: "30" },
    { key: "auto_bill", label: "Raise rent invoices automatically each period", type: "checkbox", initial: true },
    { key: "auto_send", label: "Email invoices to the tenant", type: "checkbox", initial: true },
    { key: "notes", label: "Notes", type: "textarea" },
  ];
}

export function LeasingTab({ notify }: { notify: Notify }) {
  const apps = useLoad<{ applications: ApplicationDTO[] }>("/api/property/applications");
  const leases = useLoad<{ leases: LeaseDTO[] }>("/api/property/leases");
  const units = useLoad<{ units: UnitDTO[] }>("/api/property/units");
  const [openApp, setOpenApp] = useState<string | null>(null);
  const [openLease, setOpenLease] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { money } = useFormat();
  const day = useDay();
  const error = apps.error ?? leases.error ?? units.error;
  const reload = () => Promise.all([apps.reload(), leases.reload()]);
  if (error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!apps.data || !leases.data || !units.data) return <SkeletonList count={4} label="Loading leases…" />;
  const app = apps.data.applications.find((a) => a.id === openApp) ?? null;
  const open = apps.data.applications.filter((a) => !["declined", "withdrawn", "converted"].includes(a.status));
  return (
    <div className="space-y-6">
      <section aria-labelledby="apps-h">
        <h2 id="apps-h" className="mb-2 font-semibold">Enquiries and applications</h2>
        {open.length === 0 ? <Empty title="Nothing to review" text="Enquiries from the public vacancies page appear here. A person decides every one." /> : (
          <TableScroller label="Enquiries and applications">
            <table className="w-full min-w-[640px] text-sm">
              <thead className={THEAD}><tr><th className={TH}>Name</th><th className={TH}>Unit</th><th className={TH}>Kind</th><th className={TH}>Move in</th><th className={TH}>Status</th></tr></thead>
              <tbody>{open.map((a) => <tr key={a.id} className="border-t border-border"><td className="px-3 py-2"><button type="button" className="min-h-11 text-start font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => setOpenApp(a.id)}><bdi>{a.full_name}</bdi></button>{a.files > 0 && <span className="ms-2 text-xs text-muted-foreground">{a.files} files</span>}</td><td className="px-3 py-2">{a.property_name}, {a.unit_name}</td><td className="px-3 py-2">{label(a.kind)}</td><td className="px-3 py-2">{day(a.move_in_date)}</td><td className="px-3 py-2"><StatusPill status={a.status} map={STATUS} /></td></tr>)}</tbody>
            </table>
          </TableScroller>
        )}
      </section>
      <section aria-labelledby="leases-h">
        <div className="mb-2 flex items-center justify-between gap-2"><h2 id="leases-h" className="font-semibold">Leases</h2><Button size="sm" touch disabled={units.data.units.length === 0} onClick={() => setCreating(true)}><Plus className="h-4 w-4" aria-hidden /> New lease</Button></div>
        {leases.data.leases.length === 0 ? <Empty title="No leases yet" text="Approve an application and convert it, or start a lease for a contact." /> : (
          <TableScroller label="Leases">
            <table className="w-full min-w-[720px] text-sm">
              <thead className={THEAD}><tr><th className={TH}>Lease</th><th className={TH}>Unit</th><th className={TH}>Tenant</th><th className={TH}>Rent</th><th className={TH}>Dates</th><th className={TH}>Status</th></tr></thead>
              <tbody>{leases.data.leases.map((l) => <tr key={l.id} className="border-t border-border"><td className="px-3 py-2"><button type="button" className="min-h-11 font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => setOpenLease(l.id)}>{l.number}</button></td><td className="px-3 py-2">{l.property_name}, {l.unit_name}</td><td className="px-3 py-2"><bdi>{l.tenant_name ?? "—"}</bdi></td><td className="px-3 py-2 tabular-nums">{money(l.rent_minor, l.currency)}<span className="text-xs text-muted-foreground"> {l.frequency}</span></td><td className="px-3 py-2">{day(l.start_date)} to {l.end_date ? day(l.end_date) : "open"}</td><td className="px-3 py-2"><StatusPill status={l.status} map={STATUS} /></td></tr>)}</tbody>
            </table>
          </TableScroller>
        )}
      </section>
      {creating && <FormDialog title="New lease" currency={units.data.units[0]?.currency} fields={leaseFields(units.data.units)} onClose={() => setCreating(false)} onSave={async (b) => { const r = await post<{ lease: LeaseDTO }>("/api/property/leases", b); setCreating(false); notify({ tone: "success", text: `Lease ${r.lease.number} drafted` }); await reload(); setOpenLease(r.lease.id); }} />}
      {app && <ApplicationDrawer app={app} units={units.data.units} notify={notify} onClose={() => setOpenApp(null)} reload={reload} onLease={(id) => { setOpenApp(null); setOpenLease(id); }} />}
      {openLease && <LeaseDrawer id={openLease} notify={notify} onClose={() => setOpenLease(null)} reload={reload} onOpen={setOpenLease} />}
    </div>
  );
}

function ApplicationDrawer({ app, units, notify, onClose, reload, onLease }: { app: ApplicationDTO; units: UnitDTO[]; notify: Notify; onClose: () => void; reload: () => Promise<unknown>; onLease: (id: string) => void }) {
  const [declining, setDeclining] = useState(false);
  const [converting, setConverting] = useState(false);
  const { busy, run } = useAction(notify);
  const { money, date } = useFormat();
  const day = useDay();
  const unit = units.find((u) => u.id === app.unit_id);
  const decide = (status: string, done: string) => run(() => post(`/api/property/applications/${app.id}`, { status }, "PATCH"), done, reload);
  return (
    <SideDrawer title={<bdi>{app.full_name}</bdi>} onClose={onClose}>
      <div className="space-y-5 p-4">
        <Facts items={[["Unit", `${app.property_name}, ${app.unit_name}`], ["Status", <StatusPill key="s" status={app.status} map={STATUS} />], ["Email", app.email], ["Phone", app.phone ?? "—"], ["Move in", day(app.move_in_date)], ["Household", app.household_size ?? "—"], ["Work", app.employment ?? "—"], ["Monthly income", app.income_minor && unit ? money(app.income_minor, unit.currency) : "—"], ["Consent given", app.consent_at ? date(app.consent_at) : "—"], ["Decided", app.decided_at ? date(app.decided_at) : "Not yet"]]} />
        {app.message && <p dir="auto" className="whitespace-pre-wrap rounded-md border border-border p-3 text-sm">{app.message}</p>}
        <p className="rounded-md bg-secondary/50 p-3 text-xs text-muted-foreground">Judge every applicant against the same written criteria. Do not decide on race, religion, sex, gender, sexual orientation, disability, age, family status or nationality. Nothing here is scored or rejected automatically.</p>
        {app.status !== "converted" && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" touch disabled={busy} onClick={() => void decide("reviewing", "Marked as reviewing")}>Reviewing</Button>
            <Button size="sm" variant="outline" touch disabled={busy} onClick={() => void decide("viewing", "Marked for a viewing")}>Viewing</Button>
            <Button size="sm" touch disabled={busy} onClick={() => void decide("approved", "Approved")}>Approve</Button>
            <Button size="sm" variant="ghost" touch disabled={busy} onClick={() => setDeclining(true)}>Decline…</Button>
            {["approved", "offered"].includes(app.status) && unit && <Button size="sm" touch disabled={busy} onClick={() => setConverting(true)}>Make a lease</Button>}
          </div>
        )}
        <section aria-labelledby="app-files"><h3 id="app-files" className="mb-2 text-sm font-semibold">Documents</h3><AttachmentPanel entityKind="property_application" entityId={app.id} compact /></section>
      </div>
      {declining && <FormDialog title="Decline application" saveLabel="Decline" intro="The reason is kept on the record." fields={[{ key: "reason", label: "Reason", type: "textarea", required: true }]} onClose={() => setDeclining(false)} onSave={async (b) => { await post(`/api/property/applications/${app.id}`, { status: "declined", ...b }, "PATCH"); setDeclining(false); notify({ tone: "success", text: "Declined" }); await reload(); onClose(); }} />}
      {converting && unit && <FormDialog title={`Lease for ${app.full_name}`} currency={unit.currency} fields={leaseFields(units, app)} onClose={() => setConverting(false)} onSave={async (b) => { const r = await post<{ lease: LeaseDTO }>("/api/property/leases", { ...b, unit_id: app.unit_id, application_id: app.id }); setConverting(false); notify({ tone: "success", text: `Lease ${r.lease.number} drafted` }); await reload(); onLease(r.lease.id); }} />}
    </SideDrawer>
  );
}

type LeaseForm = "send" | "signed" | "notice" | "renew" | "end" | "release" | "inspect";

function LeaseDrawer({ id, notify, onClose, reload, onOpen }: { id: string; notify: Notify; onClose: () => void; reload: () => Promise<unknown>; onOpen: (id: string) => void }) {
  const detail = useLoad<LeaseDetail>(`/api/property/leases/${id}`);
  const templates = useLoad<{ templates: Array<{ id: string; name: string; contract_type: string }> }>("/api/contracts/templates");
  const [form, setForm] = useState<LeaseForm | null>(null);
  const [inspection, setInspection] = useState<InspectionDTO | null>(null);
  const { busy, run } = useAction(notify);
  const { money } = useFormat();
  const day = useDay();
  const refresh = () => Promise.all([detail.reload(), reload()]);
  if (detail.error) return <SideDrawer title="Lease" onClose={onClose}><ErrorState message={detail.error} onRetry={() => void detail.reload()} /></SideDrawer>;
  if (!detail.data) return <SideDrawer title="Lease" onClose={onClose}><SkeletonList count={4} className="p-4" label="Loading lease…" /></SideDrawer>;
  const { lease: l, dates, charges, deposit, deposit_entries, inspections, schedule } = detail.data;
  const act = (json: Record<string, unknown>, done: string) => run(() => post(`/api/property/leases/${id}`, json), done, refresh);
  const submit = async (json: Record<string, unknown>, done: string) => {
    const r = await post<{ lease: LeaseDTO }>(`/api/property/leases/${id}`, json);
    setForm(null);
    notify({ tone: "success", text: done });
    await refresh();
    if (r.lease.id !== id) onOpen(r.lease.id);
  };
  const running = ["active", "notice"].includes(l.status);
  const payable = charges.filter((c) => c.outstanding_minor > 0 && c.invoice_id);
  return (
    <SideDrawer title={`${l.number}: ${l.unit_name}`} onClose={onClose}>
      <div className="space-y-6 p-4">
        <Facts items={[["Status", <StatusPill key="s" status={l.status} map={STATUS} />], ["Tenant", <bdi key="t">{l.tenant_name ?? "—"}</bdi>], ["Starts", day(l.start_date)], ["Ends", l.end_date ? day(l.end_date) : "Open ended"], ["Rent", `${money(l.rent_minor, l.currency)} ${l.frequency}`], ["Rent invoices", l.auto_bill ? "Raised automatically" : "Off"], ["Late fee", l.late_fee_kind === "none" ? "None" : l.late_fee_kind === "fixed" ? `${money(l.late_fee_minor, l.currency)} after ${l.late_grace_days} days` : `${l.late_fee_bp / 100}% after ${l.late_grace_days} days`], ["Give notice by", day(dates.notice_by)], ["Days left", dates.days_to_end ?? "—"]]} />
        <div className="flex flex-wrap gap-2">
          {l.status === "draft" && <Button size="sm" touch onClick={() => setForm("send")}>Send for signature</Button>}
          {["draft", "out_for_signature"].includes(l.status) && <Button size="sm" variant="outline" touch onClick={() => setForm("signed")}>Signed on paper</Button>}
          {l.status === "out_for_signature" && <Button size="sm" variant="outline" touch disabled={busy} onClick={() => void act({ action: "sync" }, "Checked")}>Check signature</Button>}
          {l.status === "signed" && <Button size="sm" touch disabled={busy} onClick={() => void act({ action: "activate" }, "Lease started")}>Start now</Button>}
          {["signed", "active", "notice"].includes(l.status) && l.deposit_minor > 0 && !deposit && <Button size="sm" variant="outline" touch disabled={busy} onClick={() => void act({ action: "request_deposit" }, "Deposit requested")}>Ask for deposit</Button>}
          {running && <Button size="sm" variant="outline" touch onClick={() => setForm("notice")}>Notice</Button>}
          {running && l.end_date && <Button size="sm" variant="outline" touch onClick={() => setForm("renew")}>Renew</Button>}
          {running && <Button size="sm" variant="ghost" touch onClick={() => setForm("end")}>End lease</Button>}
          {!["ended", "cancelled"].includes(l.status) && <Button size="sm" variant="outline" touch disabled={busy} onClick={async () => { if (!l.auto_bill || await confirmDialog({ title: "Stop automatic rent invoices?", body: "No new rent invoices are raised for this lease. Invoices already raised stay, and late fees still apply to them.", confirmLabel: "Stop", cancelLabel: "Keep on" })) await act({ action: "billing", on: !l.auto_bill }, l.auto_bill ? "Automatic rent invoices are off" : "Automatic rent invoices are on"); }}>{l.auto_bill ? "Stop rent invoices" : "Start rent invoices"}</Button>}
          {["draft", "out_for_signature", "signed"].includes(l.status) && <Button size="sm" variant="ghost" touch disabled={busy} onClick={async () => { if (await confirmDialog({ title: `Cancel lease ${l.number}?`, confirmLabel: "Cancel lease", cancelLabel: "Keep", tone: "danger" })) await act({ action: "cancel" }, "Lease cancelled"); }}>Cancel</Button>}
          {l.contract_id && <Button asChild size="sm" variant="ghost" touch><a href={`/contracts?id=${l.contract_id}`}>Contract</a></Button>}
        </div>
        <section aria-labelledby="dep-h">
          <h3 id="dep-h" className="mb-2 text-sm font-semibold">Deposit</h3>
          {!deposit ? <p className="text-sm text-muted-foreground">No deposit asked for yet.</p> : (
            <>
              <Facts items={[["Asked for", money(deposit.required_minor, deposit.currency)], ["Received", money(deposit.received_minor, deposit.currency)], ["Given back or used", money(deposit.released_minor, deposit.currency)], ["Held now", money(deposit.held_minor, deposit.currency)]]} />
              {deposit.held_minor > 0 && <Button className="mt-2" size="sm" variant="outline" touch onClick={() => setForm("release")}>Release…</Button>}
              {deposit_entries.length > 0 && <ul className="mt-2 space-y-1 text-xs text-muted-foreground">{deposit_entries.map((e) => <li key={e.id}>{label(e.kind)} {money(e.amount_minor, e.currency)} ({label(e.method)}, {e.status}){e.note ? `: ${e.note}` : ""}</li>)}</ul>}
            </>
          )}
        </section>
        <section aria-labelledby="ch-h">
          <h3 id="ch-h" className="mb-2 text-sm font-semibold">Charges</h3>
          {charges.length === 0 ? <p className="text-sm text-muted-foreground">Nothing charged yet.</p> : <ul className="divide-y divide-border text-sm">{charges.slice(0, 12).map((c) => <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span className="min-w-0 flex-1 basis-48"><span className="block break-words">{c.description}</span><span className="text-xs text-muted-foreground">Due {day(c.due_date)}</span></span><span className="flex items-center gap-2 tabular-nums">{money(c.amount_minor, c.currency)} <StatusPill status={c.invoice_status ?? c.status} map={STATUS} /></span></li>)}</ul>}
          {running && l.auto_bill && schedule.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Next: {schedule.filter((p) => p.due > today()).slice(0, 3).map((p) => `${day(p.due)} ${money(p.amount_minor, l.currency)}${p.prorated ? " (part)" : ""}`).join(" · ") || "nothing planned"}</p>}
        </section>
        <section aria-labelledby="in-h">
          <div className="mb-2 flex items-center justify-between"><h3 id="in-h" className="text-sm font-semibold">Inspections</h3><Button size="sm" variant="outline" touch onClick={() => setForm("inspect")}><Plus className="h-4 w-4" aria-hidden /> Inspection</Button></div>
          {inspections.length === 0 ? <p className="text-sm text-muted-foreground">None yet.</p> : <ul className="divide-y divide-border text-sm">{inspections.map((n) => <li key={n.id} className="flex items-center justify-between gap-2 py-2"><button type="button" className="min-h-11 text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => setInspection(n)}>{label(n.kind)}</button><StatusPill status={n.status} map={{ ...STATUS, signed: "success" }} /></li>)}</ul>}
        </section>
        <section aria-labelledby="lf-h"><h3 id="lf-h" className="mb-2 text-sm font-semibold">Unit files</h3><AttachmentPanel entityKind="property_unit" entityId={l.unit_id} compact allowPortal /></section>
      </div>
      {form === "send" && <FormDialog title="Send for signature" saveLabel="Send" intro="The template can use lease.unit, lease.rent, lease.deposit, lease.start_date and the contract fields." fields={[{ key: "template_id", label: "Contract template", type: "select", full: true, options: (templates.data?.templates ?? []).map((t) => ({ value: t.id, label: t.name })), hint: templates.data?.templates.length === 0 ? "Create a contract template first, under Contracts." : undefined }, { key: "message", label: "Message", type: "textarea" }]} onClose={() => setForm(null)} onSave={(b) => submit({ action: "send_contract", ...b }, "Sent for signature")} />}
      {form === "signed" && <FormDialog title="Signed on paper" fields={[{ key: "note", label: "Where the signed copy is", required: true, full: true }]} onClose={() => setForm(null)} onSave={(b) => submit({ action: "mark_signed", ...b }, "Marked as signed")} />}
      {form === "notice" && <FormDialog title="Record notice" intro={`The notice period is ${l.notice_days} days.`} fields={[{ key: "by", label: "Given by", type: "select", options: opts(["tenant", "landlord"]) }, { key: "given_on", label: "Given on", type: "date", required: true, initial: today() }, { key: "end_date", label: "Last day", type: "date", required: true }]} onClose={() => setForm(null)} onSave={(b) => submit({ action: "give_notice", ...b }, "Notice recorded")} />}
      {form === "renew" && <FormDialog title="Renew" currency={l.currency} intro={`A new lease starts the day after ${day(l.end_date)}. The deposit moves with it.`} fields={[{ key: "end_date", label: "New end date", type: "date", required: true }, { key: "rent_minor", label: "Rent", type: "money", initial: moneyText(l.rent_minor, l.currency) }]} onClose={() => setForm(null)} onSave={(b) => submit({ action: "renew", ...b }, "Renewal drafted")} />}
      {form === "end" && <FormDialog title="End lease" saveLabel="End lease" fields={[{ key: "ended_on", label: "Last day", type: "date", required: true, initial: today() }]} onClose={() => setForm(null)} onSave={(b) => submit({ action: "end", ...b }, "Lease ended")} />}
      {form === "inspect" && <FormDialog title="New inspection" fields={[{ key: "kind", label: "Kind", type: "select", options: opts(INSPECTION_KINDS) }, { key: "scheduled_on", label: "Date", type: "date" }]} onClose={() => setForm(null)} onSave={async (b) => { const r = await post<{ inspection: InspectionDTO }>("/api/property/inspections", { ...b, unit_id: l.unit_id, lease_id: l.id }); setForm(null); await detail.reload(); setInspection(r.inspection); }} />}
      {form === "release" && deposit && <ReleaseDialog deposit={deposit} invoices={payable} onClose={() => setForm(null)} onDone={async () => { setForm(null); notify({ tone: "success", text: "Deposit released" }); await detail.reload(); }} />}
      {inspection && <InspectionDrawer initial={inspection} notify={notify} onClose={() => { setInspection(null); void detail.reload(); }} />}
    </SideDrawer>
  );
}

export function ReleaseDialog({ deposit, invoices, onClose, onDone }: { deposit: DepositDTO; invoices: Array<{ invoice_id: string | null; description: string | null; outstanding_minor: number }>; onClose: () => void; onDone: () => Promise<void> }) {
  const { money } = useFormat();
  // One key per opened dialog: trying again after a lost answer gets the first result, not a second release.
  const [requestKey] = useState(() => crypto.randomUUID());
  return (
    <FormDialog
      title="Release deposit"
      currency={deposit.currency}
      saveLabel="Release"
      intro={`${money(deposit.held_minor, deposit.currency)} is held.`}
      fields={[
        { key: "how", label: "What to do", type: "select", full: true, options: [{ value: "bank", label: "Refund by bank" }, { value: "cash", label: "Refund in cash" }, { value: "provider", label: "Refund the online payment" }, ...invoices.filter((i) => i.invoice_id).map((i) => ({ value: `inv:${i.invoice_id}`, label: `Pay: ${i.description ?? "charge"} (${money(i.outstanding_minor, deposit.currency)})` }))] },
        { key: "amount_minor", label: "Amount", type: "money", required: true, initial: moneyText(deposit.held_minor, deposit.currency) },
        { key: "reference", label: "Reference" },
        { key: "note", label: "Reason", required: true, full: true },
      ]}
      onClose={onClose}
      onSave={async (b) => {
        const { how, ...rest } = b;
        const target = String(how);
        await post(`/api/property/deposits/${deposit.id}`, target.startsWith("inv:") ? { ...rest, kind: "deduct", invoice_id: target.slice(4), request_key: requestKey } : { ...rest, kind: "refund", method: target, request_key: requestKey });
        await onDone();
      }}
    />
  );
}

function InspectionDrawer({ initial, notify, onClose }: { initial: InspectionDTO; notify: Notify; onClose: () => void }) {
  const [n, setN] = useState(initial);
  const [items, setItems] = useState<InspectionItemT[]>(initial.items);
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [name, setName] = useState("");
  const { busy, run } = useAction(notify);
  const { date } = useFormat();
  const draft = n.status === "draft";
  const set = (i: number, patch: Partial<InspectionItemT>) => setItems(items.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = (complete: boolean) => run(async () => setN((await post<{ inspection: InspectionDTO }>(`/api/property/inspections/${n.id}`, { items, notes: notes || null, ...(complete ? { complete: true, staff_signature: { name, typed_confirm: true } } : {}) }, "PATCH")).inspection), complete ? "Inspection completed" : "Saved");
  return (
    <SideDrawer title={`${label(n.kind)} inspection, ${n.unit_name}`} onClose={onClose}>
      <div className="space-y-5 p-4">
        <ul className="space-y-3">
          {items.map((it, i) => (
            <li key={`${it.area}-${i}`} className="rounded-lg border border-border p-3">
              <div className="mb-2 text-sm font-medium">{it.area}</div>
              <div className="grid gap-2 sm:grid-cols-[10rem_1fr]">
                <Select aria-label={`Condition of ${it.area}`} disabled={!draft} value={it.condition ?? ""} onChange={(e) => set(i, { condition: (e.target.value || null) as InspectionItemT["condition"] })}><option value="">Not set</option>{CONDITIONS.map((c) => <option key={c} value={c}>{label(c)}</option>)}</Select>
                <Input aria-label={`Note on ${it.area}`} disabled={!draft} placeholder="Note" value={it.note ?? ""} onChange={(e) => set(i, { note: e.target.value || null })} />
              </div>
            </li>
          ))}
        </ul>
        {draft && <Textarea aria-label="Notes" rows={3} placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />}
        <section aria-labelledby="ph-h"><h3 id="ph-h" className="mb-2 text-sm font-semibold">Photos</h3><AttachmentPanel entityKind="property_inspection" entityId={n.id} allowPortal compact canEdit={draft} /></section>
        {draft ? (
          <div className="space-y-2 rounded-lg border border-border p-3">
            <label className="block text-xs font-medium" htmlFor="insp-sign">Your full name, as your signature</label>
            <Input id="insp-sign" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            <div className="flex flex-wrap gap-2"><Button variant="outline" touch disabled={busy} onClick={() => void save(false)}>Save draft</Button><Button touch disabled={busy || !name.trim()} onClick={() => void save(true)}>Sign and complete</Button></div>
          </div>
        ) : (
          <div className="space-y-2 text-sm">
            <p>Signed by {n.staff_signature?.name ?? "—"}{n.staff_signature ? `, ${date(n.staff_signature.at)}` : ""}</p>
            {n.tenant_signature ? <p>Tenant: {n.tenant_signature.name}, {date(n.tenant_signature.at)}</p> : (
              <div className="space-y-2 rounded-lg border border-border p-3">
                <p className="text-muted-foreground">The tenant can sign in the customer portal, or here on your device.</p>
                <label className="block text-xs font-medium" htmlFor="ten-sign">Tenant&apos;s full name, typed by the tenant</label>
                <Input id="ten-sign" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
                <Button touch disabled={busy || !name.trim()} onClick={() => void run(async () => setN((await post<{ inspection: InspectionDTO }>(`/api/property/inspections/${n.id}/sign`, { name, typed_confirm: true })).inspection), "Signed")}>Sign as tenant</Button>
              </div>
            )}
          </div>
        )}
      </div>
    </SideDrawer>
  );
}
