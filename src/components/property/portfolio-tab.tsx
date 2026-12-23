"use client";

import { useState } from "react";
import { Link2, Plus } from "lucide-react";
import { AttachmentPanel } from "@/components/attachments/attachment-panel";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Pill, StatusPill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { useFormat } from "@/components/i18n/provider";
import { SideDrawer } from "@/components/manufacturing/shared";
import { addDays, CANCELLATION_POLICIES, PROPERTY_KINDS, UNIT_KINDS, ymd } from "@/lib/property/pure.shared";
import type { PropertyReport } from "@/lib/property/reports";
import type { OwnerDTO, PropertyDTO, UnitDTO } from "@/lib/property/store";
import { errText, Facts, FormDialog, label, moneyText, opts, post, STATUS, useAction, useDay, useLoad, type FormField, type Notify } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const propertyFields = (p: PropertyDTO | undefined, defaultCurrency: string): FormField[] => [
  { key: "name", label: "Name", required: true, initial: p?.name ?? "" },
  { key: "kind", label: "Kind", type: "select", options: opts(PROPERTY_KINDS), initial: p?.kind ?? "residential" },
  ...(p ? [] : [{ key: "currency", label: "Currency", required: true, initial: defaultCurrency, hint: "Three letters. It cannot change later." } satisfies FormField]),
  { key: "timezone", label: "Timezone", required: true, initial: p?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone },
  { key: "line1", label: "Address", full: true, initial: p?.address?.line1 ?? "" },
  { key: "city", label: "City", initial: p?.address?.city ?? "" },
  { key: "postal_code", label: "Postal code", initial: p?.address?.postal_code ?? "" },
  { key: "country", label: "Country", initial: p?.address?.country ?? "" },
  { key: "amenities", label: "Amenities", type: "list", hint: "Separate with commas", initial: p?.amenities.join(", ") ?? "" },
  { key: "mgmt_fee_bp", label: "Management fee (%)", type: "percent", initial: p ? String(p.mgmt_fee_bp / 100) : "0" },
  { key: "maintenance_limit_minor", label: "Repairs need approval above", type: "money", hint: "0 = never", initial: p ? moneyText(p.maintenance_limit_minor, p.currency) : "0" },
  { key: "description", label: "Description", type: "textarea", initial: p?.description ?? "" },
];
/** Address fields are typed flat and sent as one object. */
function propertyBody(b: Record<string, unknown>): Record<string, unknown> {
  const { line1, city, postal_code, country, ...rest } = b;
  return { ...rest, address: { line1, city, postal_code, country } };
}

const unitFields = (currency: string, u?: UnitDTO): FormField[] => [
  { key: "name", label: "Name", required: true, initial: u?.name ?? "" },
  { key: "kind", label: "Kind", type: "select", options: opts(UNIT_KINDS), initial: u?.kind ?? "apartment" },
  { key: "bedrooms", label: "Bedrooms", type: "number", initial: String(u?.bedrooms ?? 1) },
  { key: "bathrooms", label: "Bathrooms", type: "number", initial: String(u?.bathrooms ?? 1) },
  { key: "size_sqm", label: "Size (m²)", type: "number", initial: u?.size_sqm ? String(u.size_sqm) : "" },
  { key: "amenities", label: "Amenities", type: "list", hint: "Separate with commas", initial: u?.amenities.join(", ") ?? "" },
  { key: "description", label: "Description", type: "textarea", initial: u?.description ?? "" },
  { key: "rent_minor", label: "Rent", type: "money", initial: u ? moneyText(u.rent_minor, currency) : "" },
  { key: "deposit_minor", label: "Deposit", type: "money", initial: u ? moneyText(u.deposit_minor, currency) : "" },
  { key: "available_from", label: "Available from", type: "date", initial: u?.available_from ?? "" },
  { key: "listed", label: "List on the public vacancies page", type: "checkbox", initial: u?.listed ?? false },
  { key: "stays_enabled", label: "Take nightly bookings online", type: "checkbox", initial: u?.stays_enabled ?? false },
  { key: "nightly_minor", label: "Nightly price", type: "money", initial: u ? moneyText(u.nightly_minor, currency) : "" },
  { key: "weekend_minor", label: "Friday and Saturday price", type: "money", hint: "0 = same as other nights", initial: u ? moneyText(u.weekend_minor, currency) : "0" },
  { key: "cleaning_minor", label: "Cleaning fee", type: "money", initial: u ? moneyText(u.cleaning_minor, currency) : "0" },
  { key: "stay_tax_bp", label: "Tax on stays (%)", type: "percent", initial: u ? String(u.stay_tax_bp / 100) : "0" },
  { key: "guest_levy_minor", label: "Levy per guest per night", type: "money", initial: u ? moneyText(u.guest_levy_minor, currency) : "0" },
  { key: "max_guests", label: "Most guests", type: "number", initial: String(u?.max_guests ?? 2) },
  { key: "min_nights", label: "Nights, at least", type: "number", initial: String(u?.min_nights ?? 1) },
  { key: "max_nights", label: "Longest stay (nights)", type: "number", initial: String(u?.max_nights ?? 30) },
  { key: "length_rules", label: "Discounts for longer stays", hint: "Nights:percent, for example 7:10, 28:20", full: true, initial: u?.length_rules.map((r) => `${r.min_nights}:${r.discount_bp / 100}`).join(", ") ?? "" },
  { key: "cancellation_policy", label: "Cancellation policy", type: "select", options: opts(CANCELLATION_POLICIES), initial: u?.cancellation_policy ?? "moderate" },
  { key: "checkin_time", label: "Arrival from", type: "time", required: true, initial: u?.checkin_time ?? "15:00" },
  { key: "checkout_time", label: "Departure by", type: "time", required: true, initial: u?.checkout_time ?? "11:00" },
  { key: "checkin_instructions", label: "Arrival instructions", type: "textarea", hint: "Guests see this only after they have paid.", initial: u?.checkin_instructions ?? "" },
];
function unitBody(b: Record<string, unknown>): Record<string, unknown> {
  const raw = typeof b.length_rules === "string" ? b.length_rules : "";
  const rules = raw.split(",").map((x) => x.trim()).filter(Boolean).map((x) => {
    const [n, p] = x.split(":").map(Number);
    if (!Number.isInteger(n) || !(p > 0)) throw new Error("Write discounts as nights:percent, for example 7:10");
    return { min_nights: n, discount_bp: Math.round(p * 100) };
  });
  return { ...b, length_rules: rules };
}

export function PortfolioTab({ notify, orgSlug }: { notify: Notify; orgSlug: string | null }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const properties = useLoad<{ properties: PropertyDTO[] }>("/api/property/properties");
  const units = useLoad<{ units: UnitDTO[] }>("/api/property/units");
  const owners = useLoad<{ owners: OwnerDTO[] }>("/api/property/owners");
  const [dialog, setDialog] = useState<"property" | "owner" | { unitFor: PropertyDTO } | { shares: PropertyDTO } | { editProperty: PropertyDTO } | { files: PropertyDTO } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const { money } = useFormat();
  const { run } = useAction(notify);
  const reload = () => Promise.all([properties.reload(), units.reload(), owners.reload()]);
  const error = properties.error ?? units.error ?? owners.error;
  if (error) return <ErrorState message={error} onRetry={() => void reload()} />;
  if (!properties.data || !units.data || !owners.data) return <SkeletonList count={3} itemClassName="h-24" label="Loading properties…" />;
  const list = properties.data.properties;
  const current = units.data.units.find((u) => u.id === open) ?? null;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        {orgSlug && <Button asChild variant="outline" size="sm" touch><a href={`/homes/${orgSlug}`} target="_blank" rel="noopener noreferrer">Vacancies page</a></Button>}
        {orgSlug && <Button asChild variant="outline" size="sm" touch><a href={`/stay/${orgSlug}`} target="_blank" rel="noopener noreferrer">Stays page</a></Button>}
        <Button className="ms-auto" size="sm" touch onClick={() => setDialog("property")}><Plus className="h-4 w-4" aria-hidden /> Add property</Button>
      </div>
      {list.length === 0 ? (
        <Empty title="No properties yet" text="Add a building or site, then its units." action={<Button data-creates onClick={() => setDialog("property")}>Add property</Button>} />
      ) : (
        list.map((p) => {
          const own = owners.data?.owners.flatMap((o) => o.properties.filter((x) => x.property_id === p.id).map((x) => `${o.name} ${x.share_bp / 100}%`)) ?? [];
          const rows = units.data?.units.filter((u) => u.property_id === p.id) ?? [];
          return (
            <section key={p.id} aria-labelledby={`prop-${p.id}`} className="rounded-xl border border-border bg-card p-4">
              <div className="mb-3 flex flex-wrap items-start gap-2">
                <div className="min-w-0">
                  <h2 id={`prop-${p.id}`} className="font-semibold">{p.name}</h2>
                  <p className="text-xs text-muted-foreground">{[label(p.kind), p.address?.city, own.length ? `Owners: ${own.join(", ")}` : "No owners recorded"].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="ms-auto flex flex-wrap gap-2">
                  <Button variant="ghost" size="sm" touch onClick={() => setDialog({ editProperty: p })}>Edit</Button>
                  <Button variant="ghost" size="sm" touch onClick={() => setDialog({ shares: p })}>Owners</Button>
                  <Button variant="ghost" size="sm" touch onClick={() => setDialog({ files: p })}>Files</Button>
                  <Button variant="outline" size="sm" touch onClick={() => setDialog({ unitFor: p })}><Plus className="h-4 w-4" aria-hidden /> Unit</Button>
                </div>
              </div>
              {rows.length === 0 ? (
                <p className="text-sm text-muted-foreground">No units yet.</p>
              ) : (
                <TableScroller label={`Units of ${p.name}`}>
                  <table className="w-full min-w-[640px] text-sm">
                    <thead className={THEAD}><tr><th className={TH}>Unit</th><th className={TH}>Let to</th><th className={TH}>Rent</th><th className={TH}>Nightly</th><th className={TH}>Public</th></tr></thead>
                    <tbody>
                      {rows.map((u) => (
                        <tr key={u.id} className="border-t border-border">
                          <td className="px-3 py-2"><button type="button" className="min-h-11 text-start font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => setOpen(u.id)}>{u.name}</button><div className="text-xs text-muted-foreground">{label(u.kind)}{u.bedrooms ? `, ${u.bedrooms} bed` : ""}</div></td>
                          <td className="px-3 py-2">{u.tenant_name ?? <span className="text-muted-foreground">Vacant</span>}</td>
                          <td className="px-3 py-2 tabular-nums">{u.rent_minor ? money(u.rent_minor, u.currency) : "—"}</td>
                          <td className="px-3 py-2 tabular-nums">{u.nightly_minor ? money(u.nightly_minor, u.currency) : "—"}</td>
                          <td className="space-x-1 px-3 py-2">{u.listed && <Pill tone="info">Listed</Pill>}{u.stays_enabled && <Pill tone="success">Bookable</Pill>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroller>
              )}
            </section>
          );
        })
      )}
      {list.length > 0 && <UnitReport />}
      <section aria-labelledby="owners-h" className="rounded-xl border border-border bg-card p-4">
        <div className="mb-3 flex items-center justify-between gap-2"><h2 id="owners-h" className="font-semibold">Owners</h2><Button variant="outline" size="sm" touch onClick={() => setDialog("owner")}><Plus className="h-4 w-4" aria-hidden /> Owner</Button></div>
        {owners.data.owners.filter((o) => !o.archived).length === 0 ? <p className="text-sm text-muted-foreground">Add owners if you manage property for other people.</p> : (
          <ul className="divide-y divide-border text-sm">{owners.data.owners.filter((o) => !o.archived).map((o) => <li key={o.id} className="flex flex-wrap justify-between gap-2 py-2"><span className="font-medium">{o.name}</span><span className="text-muted-foreground">{o.properties.map((x) => `${x.name} ${x.share_bp / 100}%`).join(", ") || "No shares"}</span></li>)}</ul>
        )}
      </section>

      {dialog === "property" && <FormDialog title="Add property" fields={propertyFields(undefined, workspaceCurrency)} onClose={() => setDialog(null)} onSave={async (b) => { await post("/api/property/properties", propertyBody(b)); setDialog(null); notify({ tone: "success", text: "Property added" }); await reload(); }} />}
      {dialog === "owner" && <FormDialog title="Add owner" fields={[{ key: "name", label: "Name", required: true }, { key: "email", label: "Email", type: "email" }, { key: "phone", label: "Phone" }, { key: "notes", label: "Notes", type: "textarea" }]} onClose={() => setDialog(null)} onSave={async (b) => { await post("/api/property/owners", b); setDialog(null); notify({ tone: "success", text: "Owner added" }); await reload(); }} />}
      {dialog && typeof dialog === "object" && "editProperty" in dialog && <FormDialog title={`Edit ${dialog.editProperty.name}`} currency={dialog.editProperty.currency} fields={propertyFields(dialog.editProperty, workspaceCurrency)} onClose={() => setDialog(null)} onSave={async (b) => { await post(`/api/property/properties/${dialog.editProperty.id}`, propertyBody(b), "PATCH"); setDialog(null); notify({ tone: "success", text: "Saved" }); await reload(); }} />}
      {dialog && typeof dialog === "object" && "unitFor" in dialog && <FormDialog title={`Add unit to ${dialog.unitFor.name}`} currency={dialog.unitFor.currency} fields={unitFields(dialog.unitFor.currency)} onClose={() => setDialog(null)} onSave={async (b) => { await post("/api/property/units", { ...unitBody(b), property_id: dialog.unitFor.id }); setDialog(null); notify({ tone: "success", text: "Unit added" }); await reload(); }} />}
      {dialog && typeof dialog === "object" && "shares" in dialog && <SharesDialog property={dialog.shares} owners={owners.data.owners.filter((o) => !o.archived)} onClose={() => setDialog(null)} onSaved={async () => { setDialog(null); notify({ tone: "success", text: "Ownership saved" }); await reload(); }} />}
      {dialog && typeof dialog === "object" && "files" in dialog && <SideDrawer title={`Files: ${dialog.files.name}`} onClose={() => setDialog(null)}><div className="p-4"><p className="mb-2 text-xs text-muted-foreground">Photos visible to customers show on every listed unit of this property.</p><AttachmentPanel entityKind="property" entityId={dialog.files.id} allowPortal compact /></div></SideDrawer>}
      {current && <UnitDrawer unit={current} orgSlug={orgSlug} notify={notify} onClose={() => setOpen(null)} reload={reload} run={run} />}
    </div>
  );
}

function SharesDialog({ property, owners, onClose, onSaved }: { property: PropertyDTO; owners: OwnerDTO[]; onClose: () => void; onSaved: () => Promise<void> }) {
  const [shares, setShares] = useState<Record<string, string>>(() => Object.fromEntries(owners.map((o) => [o.id, String((o.properties.find((x) => x.property_id === property.id)?.share_bp ?? 0) / 100)])));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const total = Object.values(shares).reduce((a, v) => a + (Number(v) || 0), 0);
  async function save() {
    setBusy(true);
    try {
      await post(`/api/property/properties/${property.id}/owners`, { owners: Object.entries(shares).map(([owner_id, v]) => ({ owner_id, share_bp: Math.round((Number(v) || 0) * 100) })).filter((x) => x.share_bp > 0) }, "PUT");
      await onSaved();
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  }
  return (
    <Dialog title={`Owners of ${property.name}`} onClose={onClose}>
      {owners.length === 0 ? <p className="text-sm text-muted-foreground">Add an owner first.</p> : <div className="space-y-3">{owners.map((o) => <Field key={o.id} label={`${o.name} (%)`}><Input type="number" min={0} max={100} step="any" inputMode="decimal" value={shares[o.id] ?? "0"} onChange={(e) => setShares({ ...shares, [o.id]: e.target.value })} /></Field>)}</div>}
      <p className={`mt-3 text-sm ${total > 100 ? "text-destructive" : "text-muted-foreground"}`} aria-live="polite">Total {total}%. Anything below 100% stays with your business.</p>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error}</p>}
      <DialogFooter><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={busy || total > 100} onClick={() => void save()}>Save</Button></DialogFooter>
    </Dialog>
  );
}

function UnitDrawer({ unit, orgSlug, notify, onClose, reload, run }: { unit: UnitDTO; orgSlug: string | null; notify: Notify; onClose: () => void; reload: () => Promise<unknown>; run: (fn: () => Promise<unknown>, done: string, after?: () => unknown) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [icsUrl, setIcsUrl] = useState<string | null>(null);
  const { money } = useFormat();
  const day = useDay();
  return (
    <SideDrawer title={`${unit.property_name}, ${unit.name}`} onClose={onClose}>
      <div className="space-y-5 p-4">
        <Facts items={[["Status", <StatusPill key="s" status={unit.lease_id ? "active" : "draft"} map={STATUS} label={unit.lease_id ? "Let" : "Vacant"} />], ["Tenant", unit.tenant_name ?? "—"], ["Rent", unit.rent_minor ? money(unit.rent_minor, unit.currency) : "—"], ["Deposit", unit.deposit_minor ? money(unit.deposit_minor, unit.currency) : "—"], ["Available from", day(unit.available_from)], ["Nightly", unit.nightly_minor ? money(unit.nightly_minor, unit.currency) : "—"], ["Amenities", unit.amenities.join(", ") || "—"], ["Guests", String(unit.max_guests)]]} />
        <div className="flex flex-wrap gap-2">
          <Button size="sm" touch onClick={() => setEditing(true)}>Edit</Button>
          {orgSlug && unit.listed && <Button asChild variant="outline" size="sm" touch><a href={`/homes/${orgSlug}/${unit.slug}`} target="_blank" rel="noopener noreferrer">Listing</a></Button>}
          {orgSlug && unit.stays_enabled && <Button asChild variant="outline" size="sm" touch><a href={`/stay/${orgSlug}/${unit.slug}`} target="_blank" rel="noopener noreferrer">Booking page</a></Button>}
          <Button variant="outline" size="sm" touch onClick={async () => { if (unit.has_ics_link && !(await confirmDialog({ title: "Make a new calendar link?", body: "The current link stops working everywhere it is used.", confirmLabel: "New link" }))) return; await run(async () => setIcsUrl((await post<{ url: string }>(`/api/property/units/${unit.id}/ics`)).url), "Calendar link ready", reload); }}><Link2 className="h-4 w-4" aria-hidden /> Calendar link</Button>
          <Button variant="ghost" size="sm" touch onClick={async () => { if (await confirmDialog({ title: `Archive ${unit.name}?`, confirmLabel: "Archive", tone: "danger" })) await run(() => post(`/api/property/units/${unit.id}`, { status: "archived" }, "PATCH"), "Unit archived", async () => { onClose(); await reload(); }); }}>Archive</Button>
        </div>
        {icsUrl && <Banner tone="success" onDismiss={() => setIcsUrl(null)}><span className="block text-sm">Paste this into the other booking site. It is shown once.</span><code dir="ltr" className="mt-1 block break-all text-xs">{icsUrl}</code></Banner>}
        <section aria-labelledby="unit-files"><h3 id="unit-files" className="mb-2 text-sm font-semibold">Photos and documents</h3><p className="mb-2 text-xs text-muted-foreground">Mark a photo as visible to customers to show it on the public pages.</p><AttachmentPanel entityKind="property_unit" entityId={unit.id} allowPortal compact /></section>
      </div>
      {editing && <FormDialog title={`Edit ${unit.name}`} currency={unit.currency} fields={unitFields(unit.currency, unit)} onClose={() => setEditing(false)} onSave={async (b) => { await post(`/api/property/units/${unit.id}`, unitBody(b), "PATCH"); setEditing(false); notify({ tone: "success", text: "Saved" }); await reload(); }} />}
    </SideDrawer>
  );
}

/** Occupancy and revenue per unit over a chosen period. */
function UnitReport() {
  const [days, setDays] = useState("30");
  const to = addDays(ymd(new Date()), 1);
  const r = useLoad<{ report: PropertyReport }>(`/api/property/reports?from=${addDays(to, -Number(days))}&to=${to}`);
  const { money } = useFormat();
  return (
    <section aria-labelledby="rep-h" className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="rep-h" className="font-semibold">Occupancy and revenue by unit</h2>
        <Select aria-label="Period" className="w-full sm:w-44" value={days} onChange={(e) => setDays(e.target.value)}><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 365 days</option></Select>
      </div>
      {r.error ? <ErrorState message={r.error} onRetry={() => void r.reload()} /> : !r.data ? <SkeletonList count={3} label="Loading report…" /> : (
        <TableScroller label="Occupancy and revenue by unit">
          <table className="w-full min-w-[640px] text-sm">
            <thead className={THEAD}><tr><th className={TH}>Unit</th><th className={TH}>Occupied</th><th className={TH}>Let</th><th className={TH}>Stays</th><th className={TH}>Rent</th><th className={TH}>Stay income</th><th className={TH}>Revenue</th></tr></thead>
            <tbody>{r.data.report.units.map((u) => <tr key={u.unit_id} className="border-t border-border"><td className="px-3 py-2">{u.unit_name}<div className="text-xs text-muted-foreground">{u.property_name}</div></td><td className="px-3 py-2 tabular-nums">{u.occupancy_pct}%</td><td className="px-3 py-2 tabular-nums">{u.let_nights} nights</td><td className="px-3 py-2 tabular-nums">{u.stay_nights} nights</td><td className="px-3 py-2 tabular-nums">{money(u.rent_minor, u.currency)}</td><td className="px-3 py-2 tabular-nums">{money(u.stay_minor, u.currency)}</td><td className="px-3 py-2 font-medium tabular-nums">{money(u.revenue_minor, u.currency)}</td></tr>)}</tbody>
          </table>
        </TableScroller>
      )}
    </section>
  );
}

/** Property picker used by the other tabs. */
export function PropertySelect({ value, onChange, properties }: { value: string; onChange: (v: string) => void; properties: PropertyDTO[] }) {
  return <Select aria-label="Property" className="w-full sm:w-64" value={value} onChange={(e) => onChange(e.target.value)}>{properties.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>;
}
