"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { AttachmentPanel } from "@/components/attachments/attachment-panel";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Pill, StatusPill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { useFormat } from "@/components/i18n/provider";
import { SideDrawer } from "@/components/manufacturing/shared";
import type { DepositDTO } from "@/lib/property/deposits";
import type { HireBookingDTO, HireItemDTO } from "@/lib/property/hire";
import { HIRE_KINDS, USAGE_UNITS } from "@/lib/property/pure.shared";
import { ReleaseDialog } from "./leasing-tab";
import { Facts, FormDialog, label, moneyText, opts, post, STATUS, useAction, useLoad, type FormField, type Notify } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const itemFields = (products: Array<{ id: string; name: string }>, i: HireItemDTO | undefined, defaultCurrency: string): FormField[] => [
  { key: "name", label: "Name", required: true, initial: i?.name ?? "" },
  { key: "kind", label: "Kind", type: "select", options: opts(HIRE_KINDS), initial: i?.kind ?? "equipment" },
  { key: "registration", label: "Registration or serial number", initial: i?.registration ?? "" },
  ...(i ? [] : [
    { key: "product_id", label: "Stock product", type: "select", options: [{ value: "", label: "Not in inventory" }, ...products.map((p) => ({ value: p.id, label: p.name }))], hint: "Shares availability with equipment checkouts" } satisfies FormField,
    { key: "currency", label: "Currency", required: true, initial: defaultCurrency } satisfies FormField,
  ]),
  { key: "qty", label: "How many", type: "number", initial: String(i?.qty ?? 1), hint: "A stock product uses its stock on hand" },
  { key: "hourly_minor", label: "Per hour", type: "money", initial: i ? moneyText(i.hourly_minor, i.currency) : "0" },
  { key: "daily_minor", label: "Per day", type: "money", initial: i ? moneyText(i.daily_minor, i.currency) : "0" },
  { key: "deposit_minor", label: "Deposit each", type: "money", initial: i ? moneyText(i.deposit_minor, i.currency) : "0" },
  { key: "tax_bp", label: "Tax (%)", type: "percent", initial: i ? String(i.tax_bp / 100) : "0" },
  { key: "usage_unit", label: "Meter", type: "select", options: [{ value: "", label: "None" }, ...opts(USAGE_UNITS)], initial: i?.usage_unit ?? "" },
  { key: "included_per_day", label: "Included per day", type: "number", initial: String(i?.included_per_day ?? 0) },
  { key: "overage_minor", label: "Each unit over", type: "money", initial: i ? moneyText(i.overage_minor, i.currency) : "0" },
  { key: "late_hourly_minor", label: "Each late hour", type: "money", initial: i ? moneyText(i.late_hourly_minor, i.currency) : "0" },
  { key: "buffer_minutes", label: "Minutes between hires", type: "number", initial: String(i?.buffer_minutes ?? 0) },
  { key: "current_reading", label: "Meter reading now", type: "number", initial: String(i?.current_reading ?? 0) },
  { key: "description", label: "Description", type: "textarea", initial: i?.description ?? "" },
];

export function HireTab({ notify }: { notify: Notify }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const items = useLoad<{ items: HireItemDTO[] }>("/api/property/hire/items");
  const bookings = useLoad<{ bookings: HireBookingDTO[] }>("/api/property/hire/bookings");
  const products = useLoad<{ products: Array<{ id: string; name: string }> }>("/api/products");
  const [dialog, setDialog] = useState<"item" | "book" | { edit: HireItemDTO } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { money, date } = useFormat();
  const reload = () => Promise.all([items.reload(), bookings.reload()]);
  const error = items.error ?? bookings.error;
  if (error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!items.data || !bookings.data) return <SkeletonList count={4} label="Loading hire…" />;
  const when = (iso: string) => date(iso, { dateStyle: "medium", timeStyle: "short" });
  const overdue = (b: HireBookingDTO) => b.status === "out" && new Date(b.ends_at).getTime() < Date.now();
  return (
    <div className="space-y-8">
      <section aria-labelledby="hb-h">
        <div className="mb-2 flex items-center justify-between gap-2"><h2 id="hb-h" className="font-semibold">Bookings</h2><Button size="sm" touch disabled={items.data.items.length === 0} onClick={() => setDialog("book")}><Plus className="h-4 w-4" aria-hidden /> New booking</Button></div>
        {bookings.data.bookings.length === 0 ? <Empty title="No bookings yet" text={items.data.items.length === 0 ? "Add a vehicle or piece of equipment below first. Then you can book it for a customer." : "Reserve a vehicle or a piece of equipment for a customer."} /> : (
          <TableScroller label="Hire bookings">
            <table className="w-full min-w-[720px] text-sm">
              <thead className={THEAD}><tr><th className={TH}>Booking</th><th className={TH}>Item</th><th className={TH}>From</th><th className={TH}>To</th><th className={TH}>Price</th><th className={TH}>Status</th></tr></thead>
              <tbody>{bookings.data.bookings.map((b) => <tr key={b.id} className="border-t border-border"><td className="px-3 py-2"><button type="button" className="min-h-11 text-start font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => setOpen(b.id)}>{b.number}</button><div className="text-xs text-muted-foreground"><bdi>{b.customer_name}</bdi></div></td><td className="px-3 py-2">{b.item_name}{b.qty > 1 ? ` × ${b.qty}` : ""}</td><td className="px-3 py-2">{when(b.starts_at)}</td><td className="px-3 py-2">{when(b.ends_at)}</td><td className="px-3 py-2 tabular-nums">{money(b.total_minor, b.currency)}</td><td className="space-x-1 px-3 py-2"><StatusPill status={b.status} map={STATUS} />{overdue(b) && <Pill tone="danger">Late</Pill>}</td></tr>)}</tbody>
            </table>
          </TableScroller>
        )}
      </section>
      <section aria-labelledby="hi-h">
        <div className="mb-2 flex items-center justify-between gap-2"><h2 id="hi-h" className="font-semibold">Vehicles and equipment</h2><Button size="sm" variant="outline" touch onClick={() => setDialog("item")}><Plus className="h-4 w-4" aria-hidden /> Add item</Button></div>
        {items.data.items.length === 0 ? <p className="text-sm text-muted-foreground">Nothing for hire yet.</p> : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{items.data.items.map((i) => <li key={i.id} className="rounded-lg border border-border bg-card p-3 text-sm"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><div className="font-medium">{i.name}</div><div className="text-xs text-muted-foreground">{[label(i.kind), i.registration, i.product_name ? `Stock: ${i.product_name}` : null].filter(Boolean).join(" · ")}</div></div><Button size="sm" variant="ghost" touch onClick={() => setDialog({ edit: i })}>Edit</Button></div><p className="mt-2 text-muted-foreground">{[i.hourly_minor ? `${money(i.hourly_minor, i.currency)} an hour` : null, i.daily_minor ? `${money(i.daily_minor, i.currency)} a day` : null, i.deposit_minor ? `deposit ${money(i.deposit_minor, i.currency)}` : null].filter(Boolean).join(", ")}</p><p className="text-muted-foreground">{i.qty} available in all{i.usage_unit ? `, meter at ${i.current_reading} ${i.usage_unit}` : ""}</p></li>)}</ul>
        )}
      </section>
      {dialog === "item" && <FormDialog title="Add item" fields={itemFields(products.data?.products ?? [], undefined, workspaceCurrency)} onClose={() => setDialog(null)} onSave={async (b) => { await post("/api/property/hire/items", b); setDialog(null); notify({ tone: "success", text: "Item added" }); await reload(); }} />}
      {dialog && typeof dialog === "object" && <FormDialog title={`Edit ${dialog.edit.name}`} currency={dialog.edit.currency} fields={itemFields([], dialog.edit, workspaceCurrency)} onClose={() => setDialog(null)} onSave={async (b) => { await post(`/api/property/hire/items/${dialog.edit.id}`, b, "PATCH"); setDialog(null); notify({ tone: "success", text: "Saved" }); await reload(); }} />}
      {dialog === "book" && <FormDialog title="New booking" saveLabel="Reserve" intro="The customer is sent the hire invoice, and the deposit request if there is one." fields={[{ key: "item_id", label: "Item", type: "select", full: true, options: items.data.items.map((i) => ({ value: i.id, label: i.name })) }, { key: "qty", label: "How many", type: "number", initial: "1" }, { key: "customer_name", label: "Customer", required: true }, { key: "customer_email", label: "Email", type: "email", required: true }, { key: "customer_phone", label: "Phone" }, { key: "starts_at", label: "From", type: "datetime", required: true }, { key: "ends_at", label: "To", type: "datetime", required: true }, { key: "notes", label: "Notes", type: "textarea" }]} onClose={() => setDialog(null)} onSave={async (b) => { const r = await post<{ booking: HireBookingDTO }>("/api/property/hire/bookings", b); setDialog(null); notify({ tone: "success", text: `${r.booking.number} reserved` }); await reload(); }} />}
      {open && <BookingDrawer id={open} notify={notify} onClose={() => setOpen(null)} reload={reload} />}
    </div>
  );
}

function BookingDrawer({ id, notify, onClose, reload }: { id: string; notify: Notify; onClose: () => void; reload: () => Promise<unknown> }) {
  const d = useLoad<{ booking: HireBookingDTO; deposit: DepositDTO | null }>(`/api/property/hire/bookings/${id}`);
  const [form, setForm] = useState<"out" | "in" | "release" | null>(null);
  const { busy, run } = useAction(notify);
  const { money, date } = useFormat();
  const refresh = () => Promise.all([d.reload(), reload()]);
  if (!d.data) return <SideDrawer title="Booking" onClose={onClose}>{d.error ? <ErrorState message={d.error} onRetry={() => void d.reload()} /> : <SkeletonList count={4} className="p-4" label="Loading booking…" />}</SideDrawer>;
  const { booking: b, deposit } = d.data;
  const when = (iso: string | null) => (iso ? date(iso, { dateStyle: "medium", timeStyle: "short" }) : "—");
  const note = (c: Record<string, unknown> | null) => [c?.notes, Array.isArray(c?.marks) ? (c.marks as unknown[]).join(", ") : null, c?.damage_note].filter((x): x is string => typeof x === "string" && x.length > 0).join(" · ") || "—";
  const body = (f: Record<string, unknown>): Record<string, unknown> => {
    const { notes, marks, fuel_pct, signature, ...rest } = f;
    return { ...rest, condition: { notes, marks, ...(fuel_pct === undefined ? {} : { fuel_pct }), ...(typeof signature === "string" && signature ? { signature: { name: signature, typed_confirm: true } } : {}) } };
  };
  const condition: FormField[] = [
    ...(b.usage_unit ? [{ key: "reading", label: `Meter (${b.usage_unit})`, type: "number", required: true } satisfies FormField] : []),
    ...(b.item_kind === "vehicle" ? [{ key: "fuel_pct", label: "Fuel (%)", type: "number" } satisfies FormField] : []),
    { key: "marks", label: "Marks and damage", type: "list", full: true, hint: "Separate with commas" },
    { key: "notes", label: "Condition notes", type: "textarea" },
    { key: "signature", label: "Customer's name, as signature", full: true },
  ];
  return (
    <SideDrawer title={`${b.number}: ${b.item_name}`} onClose={onClose}>
      <div className="space-y-5 p-4">
        <Facts items={[["Status", <StatusPill key="s" status={b.status} map={STATUS} />], ["Customer", <bdi key="c">{b.customer_name}</bdi>], ["From", when(b.starts_at)], ["To", when(b.ends_at)], ["Price", money(b.total_minor, b.currency)], ["Invoice", b.invoice_status ? label(b.invoice_status) : "—"], ["Went out", when(b.out_at)], ["Came back", when(b.in_at)], ["Meter out", b.out_reading ?? "—"], ["Meter back", b.in_reading ?? "—"], ["Condition out", note(b.out_condition)], ["Condition back", note(b.in_condition)], ["Extras", money(b.extra_minor, b.currency)], ["Damage", money(b.damage_minor, b.currency)]]} />
        {deposit && <p className="rounded-md bg-secondary/50 p-3 text-sm">Deposit: {money(deposit.received_minor, deposit.currency)} received of {money(deposit.required_minor, deposit.currency)}, {money(deposit.held_minor, deposit.currency)} held.</p>}
        <div className="flex flex-wrap gap-2">
          {b.status === "reserved" && <Button size="sm" touch onClick={() => setForm("out")}>Check out</Button>}
          {b.status === "out" && <Button size="sm" touch onClick={() => setForm("in")}>Check in</Button>}
          {deposit && deposit.held_minor > 0 && b.status !== "out" && <Button size="sm" variant="outline" touch onClick={() => setForm("release")}>Release deposit…</Button>}
          {b.status === "reserved" && <Button size="sm" variant="ghost" touch disabled={busy} onClick={async () => { if (await confirmDialog({ title: `Cancel ${b.number}?`, body: "Unpaid invoices are voided. What was paid for the hire and its deposit go back to the customer.", confirmLabel: "Cancel booking", cancelLabel: "Keep", tone: "danger" })) await run(() => post(`/api/property/hire/bookings/${id}`, { action: "cancel" }), "Booking cancelled", refresh); }}>Cancel</Button>}
        </div>
        <section aria-labelledby="hf-h"><h3 id="hf-h" className="mb-2 text-sm font-semibold">Photos</h3><AttachmentPanel entityKind="hire_booking" entityId={b.id} allowPortal compact /></section>
      </div>
      {form === "out" && <FormDialog title="Check out" saveLabel="Hand over" fields={[...condition, ...(deposit && deposit.received_minor < deposit.required_minor ? [{ key: "skip_deposit", label: "Hand over without the deposit", type: "checkbox" } satisfies FormField] : [])]} onClose={() => setForm(null)} onSave={async (f) => { await post(`/api/property/hire/bookings/${id}`, { action: "check_out", ...body(f) }); setForm(null); notify({ tone: "success", text: "Handed over" }); await refresh(); }} />}
      {form === "in" && <FormDialog title="Check in" currency={b.currency} saveLabel="Take back" intro="Extra use and late hours are added for you." fields={[...condition, { key: "damage_minor", label: "Damage charge", type: "money" }, { key: "damage_note", label: "What was damaged" }]} onClose={() => setForm(null)} onSave={async (f) => { await post(`/api/property/hire/bookings/${id}`, { action: "check_in", ...body(f) }); setForm(null); notify({ tone: "success", text: "Taken back" }); await refresh(); }} />}
      {form === "release" && deposit && <ReleaseDialog deposit={deposit} invoices={b.final_invoice_id ? [{ invoice_id: b.final_invoice_id, description: "Extras and damage", outstanding_minor: b.extra_minor + b.damage_minor }] : []} onClose={() => setForm(null)} onDone={async () => { setForm(null); notify({ tone: "success", text: "Deposit released" }); await refresh(); }} />}
    </SideDrawer>
  );
}
