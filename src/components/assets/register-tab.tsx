"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Plus, Printer, Tags } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { api, minorStep, toMinor } from "@/components/finance/shared";
import { fmtMoney } from "@/lib/money/format";
import { minorToText } from "@/lib/money/minor";
import { previousPeriodKey, type DepreciationRow } from "@/lib/assets/pure";
import type { AssetDTO, MaintenanceDTO } from "@/lib/assets/assets";
import { errText, SideDrawer, useDrawerNotice, type Notice } from "@/components/manufacturing/shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const STATUS_MAP = { in_service: "success", maintenance: "warning", disposed: "neutral" } as const;

export function RegisterTab({ selected, onSelect, notify }: { selected: string | null; onSelect: (id: string | null) => void; notify: (n: Notice) => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [assets, setAssets] = useState<AssetDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const [running, setRunning] = useState(false);
  const load = useCallback(async () => {
    try {
      setAssets((await api<{ assets: AssetDTO[] }>(`/api/assets?limit=200${q ? `&q=${encodeURIComponent(q)}` : ""}`)).assets);
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load assets"));
    }
  }, [q]);
  useEffect(() => {
    void load();
  }, [load]);

  async function runDepreciation() {
    const period = previousPeriodKey();
    const month = new Date(`${period}-15T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });
    if (!(await confirmDialog({ title: `Record depreciation for ${month}?`, body: "This writes down the value of each asset for that month. Running it again for the same month changes nothing.", confirmLabel: "Record depreciation" }))) return;
    setRunning(true);
    try {
      const out = await api<{ posted: unknown[] }>("/api/assets/depreciation", { method: "POST", body: JSON.stringify({ period_key: period }) });
      notify({ tone: "success", text: out.posted.length === 0 ? `Nothing new to record for ${month}` : `Depreciation recorded for ${out.posted.length} asset${out.posted.length === 1 ? "" : "s"}, ${month}` });
      await load();
    } catch (e) {
      notify({ tone: "error", text: errText(e, "Depreciation run failed") });
    } finally {
      setRunning(false);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!assets) return <Loading label="Loading assets…" />;
  const total = assets.filter((a) => a.status !== "disposed").reduce((s, a) => s + a.book_value_minor, 0);
  const currency = assets[0]?.currency ?? workspaceCurrency;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <SearchField value={q} onChange={setQ} label="Search assets" placeholder="Name, code, serial" className="w-full sm:w-64" />
        <span className="text-sm text-muted-foreground">Value now {fmtMoney(total, currency)}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button data-creates variant="outline" size="sm" touch disabled={running} onClick={() => void runDepreciation()}>{running && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Record depreciation</Button>
          <Button asChild variant="outline" size="sm" touch><a href="/api/assets/labels" target="_blank" rel="noopener noreferrer"><Tags className="h-4 w-4" aria-hidden /> All labels</a></Button>
          <Button size="sm" touch onClick={() => setCreating(true)}><Plus className="h-4 w-4" aria-hidden /> New asset</Button>
        </div>
      </div>
      {assets.length === 0 ? (
        <Empty
          title={q ? "No matching assets" : "No assets yet"}
          text={q ? "Try another name, code or serial number." : "Add vehicles, machines and equipment to track what they are worth, who has them and when they need servicing."}
          action={q ? <Button variant="outline" touch onClick={() => setQ("")}>Clear search</Button> : <Button data-creates touch onClick={() => setCreating(true)}>New asset</Button>}
        />
      ) : (
        <TableScroller label="Asset register">
          <table className="w-full min-w-[720px] text-sm">
            <thead className={THEAD}><tr><th className={TH}>Asset</th><th className={TH}>Category</th><th className={TH}>Status</th><th className={TH}>Cost</th><th className={TH}>Value now</th><th className={TH}>Assigned to</th><th className={TH}>Next service</th></tr></thead>
            <tbody>
              {assets.map((a) => (
                <tr key={a.id} className="border-t border-border">
                  <td className="px-3 py-2"><button type="button" className="text-left font-medium text-primary hover:underline" onClick={() => onSelect(a.code)}>{a.name}</button><div className="text-xs text-muted-foreground">{a.code}{a.serial_number ? ` · S/N ${a.serial_number}` : ""}</div></td>
                  <td className="px-3 py-2">{a.category ?? "—"}</td>
                  <td className="px-3 py-2"><StatusPill status={a.status} map={STATUS_MAP} /></td>
                  <td className="px-3 py-2 tabular-nums">{fmtMoney(a.cost_minor, a.currency)}</td>
                  <td className="px-3 py-2 tabular-nums">{fmtMoney(a.book_value_minor, a.currency)}</td>
                  <td className="px-3 py-2">{a.assigned_staff_name ?? "—"}</td>
                  <td className="px-3 py-2">{a.next_maintenance_due_at ? new Date(a.next_maintenance_due_at).toLocaleDateString() : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
      {creating && <CreateAssetDialog onClose={() => setCreating(false)} onCreated={(a) => { setCreating(false); notify({ tone: "success", text: `${a.code} registered` }); void load(); onSelect(a.code); }} />}
      {selected && <AssetDrawer idOrCode={selected} onClose={() => onSelect(null)} onChanged={() => void load()} notify={notify} />}
    </div>
  );
}

function CreateAssetDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (a: AssetDTO) => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [f, setF] = useState({ name: "", category: "", serial_number: "", purchase_date: new Date().toISOString().slice(0, 10), cost: "", salvage: "0", life: "60", method: "straight_line", notes: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setErr(null);
    try {
      const body = { name: f.name, category: f.category || null, serial_number: f.serial_number || null, purchase_date: f.purchase_date, cost_minor: toMinor(f.cost, workspaceCurrency), salvage_minor: toMinor(f.salvage, workspaceCurrency), useful_life_months: Math.max(1, Math.trunc(Number(f.life) || 60)), method: f.method, notes: f.notes || null };
      onCreated((await api<{ asset: AssetDTO }>("/api/assets", { method: "POST", body: JSON.stringify(body) })).asset);
    } catch (e) {
      setErr(errText(e, "Could not save the asset"));
    } finally {
      setBusy(false);
    }
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog title="New asset" onClose={onClose}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" required className="sm:col-span-2"><Input value={f.name} onChange={set("name")} /></Field>
        <Field label="Category"><Input value={f.category} onChange={set("category")} placeholder="Vehicles, Machinery…" /></Field>
        <Field label="Serial number"><Input value={f.serial_number} onChange={set("serial_number")} /></Field>
        <Field label="In use since" required><Input type="date" value={f.purchase_date} onChange={set("purchase_date")} /></Field>
        <Field label={`Purchase price (${workspaceCurrency})`} required><Input type="number" min={0} step={minorStep(workspaceCurrency)} inputMode="decimal" value={f.cost} onChange={set("cost")} /></Field>
        <Field label="Resale value at the end" hint="What you expect to get for it after its useful life."><Input type="number" min={0} step={minorStep(workspaceCurrency)} inputMode="decimal" value={f.salvage} onChange={set("salvage")} /></Field>
        <Field label="Useful life (months)"><Input type="number" min={1} inputMode="numeric" value={f.life} onChange={set("life")} /></Field>
        <Field label="How value drops">
          <Select value={f.method} onChange={set("method")}>
            <option value="straight_line">Same amount every month</option>
            <option value="declining">Faster at first (double declining)</option>
          </Select>
        </Field>
        <Field label="Notes" className="sm:col-span-2"><Textarea rows={2} value={f.notes} onChange={set("notes")} /></Field>
      </div>
      {err && <p role="alert" className="mt-2 text-sm text-destructive">{err}</p>}
      <DialogFooter>
        <Button variant="ghost" touch onClick={onClose}>Cancel</Button>
        <Button touch disabled={busy || !f.name || !f.cost} onClick={() => void save()}>{busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}Save</Button>
      </DialogFooter>
    </Dialog>
  );
}

function ScheduleChart({ rows, currency }: { rows: Array<DepreciationRow & { posted: boolean }>; currency: string }) {
  const max = Math.max(1, ...rows.map((r) => r.book_value_minor + r.amount_minor));
  const w = 600;
  const h = 140;
  const bw = w / Math.max(rows.length, 1);
  return (
    <figure>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-36 w-full" role="img" aria-label="Value by month (table below)">
        {rows.map((r, i) => {
          const bh = (r.book_value_minor / max) * (h - 10);
          return <rect key={r.period_key} x={i * bw + 1} y={h - bh} width={Math.max(bw - 2, 1)} height={bh} className={r.posted ? "fill-primary" : "fill-primary/30"}><title>{`${r.period_key}: ${fmtMoney(r.book_value_minor, currency)}`}</title></rect>;
        })}
      </svg>
      <figcaption className="text-xs text-muted-foreground">Value at the end of each month. Solid bars are already recorded.</figcaption>
    </figure>
  );
}

function AssetDrawer({ idOrCode, onClose, onChanged, notify }: { idOrCode: string; onClose: () => void; onChanged: () => void; notify: (n: Notice) => void }) {
  const [asset, setAsset] = useState<AssetDTO | null>(null);
  const [schedule, setSchedule] = useState<Array<DepreciationRow & { posted: boolean }>>([]);
  const [maint, setMaint] = useState<MaintenanceDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [proceeds, setProceeds] = useState("0");
  const [mDue, setMDue] = useState("");
  const [mKind, setMKind] = useState("preventive");
  const [mTitle, setMTitle] = useState("");
  const [mEvery, setMEvery] = useState("");
  const { banner, report } = useDrawerNotice(notify);
  const load = useCallback(async () => {
    try {
      const a = (await api<{ asset: AssetDTO }>(`/api/assets/${encodeURIComponent(idOrCode)}`)).asset;
      setAsset(a);
      const [s, m] = await Promise.all([api<{ schedule: Array<DepreciationRow & { posted: boolean }> }>(`/api/assets/${a.id}/schedule`), api<{ maintenance: MaintenanceDTO[] }>(`/api/assets/${a.id}/maintenance`)]);
      setSchedule(s.schedule);
      setMaint(m.maintenance);
      setError(null);
    } catch (e) {
      setError(errText(e, "Could not load the asset"));
    }
  }, [idOrCode]);
  useEffect(() => {
    void load();
  }, [load]);
  const disposed = asset?.status === "disposed";
  const yearSchedule = useMemo(() => schedule, [schedule]);

  async function post(path: string, body: Record<string, unknown>, ok: string) {
    try {
      await api(path, { method: "POST", body: JSON.stringify(body) });
      report({ tone: "success", text: ok });
      onChanged();
      await load();
    } catch (e) {
      report({ tone: "error", text: errText(e, "Could not save") });
    }
  }

  return (
    <SideDrawer title={asset ? `${asset.name} (${asset.code})` : "Asset"} onClose={onClose}>
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !asset ? <Loading /> : (
        <div className="space-y-5 text-sm">
          {banner}
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill status={asset.status} map={STATUS_MAP} />
            <span>{fmtMoney(asset.cost_minor, asset.currency)} · {asset.useful_life_months} months useful life</span>
            <Button asChild variant="outline" size="sm" touch className="ml-auto"><a href={`/api/assets/${asset.id}/label`} target="_blank" rel="noopener noreferrer"><Printer className="h-4 w-4" aria-hidden /> Label</a></Button>
          </div>
          <section aria-label="Depreciation schedule">
            <h3 className="mb-2 font-semibold">Depreciation</h3>
            {yearSchedule.length === 0 ? <p className="text-muted-foreground">Nothing to depreciate: the resale value covers the price.</p> : (
              <>
                <ScheduleChart rows={yearSchedule} currency={asset.currency} />
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs text-primary">Schedule table ({yearSchedule.length} months)</summary>
                  <TableScroller label="Depreciation schedule" className="mt-2 max-h-72">
                    <table className="w-full min-w-[420px] text-xs">
                      <thead className={THEAD}><tr><th className={TH}>Month</th><th className={TH}>Depreciation</th><th className={TH}>Accumulated</th><th className={TH}>Value</th><th className={TH}>Recorded</th></tr></thead>
                      <tbody>
                        {yearSchedule.map((r) => (
                          <tr key={r.period_key} className="border-t border-border">
                            <td className="px-3 py-1">{r.period_key}</td>
                            <td className="px-3 py-1 tabular-nums">{fmtMoney(r.amount_minor, asset.currency)}</td>
                            <td className="px-3 py-1 tabular-nums">{fmtMoney(r.accumulated_minor, asset.currency)}</td>
                            <td className="px-3 py-1 tabular-nums">{fmtMoney(r.book_value_minor, asset.currency)}</td>
                            <td className="px-3 py-1">{r.posted ? "Yes" : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </TableScroller>
                </details>
              </>
            )}
          </section>
          <section aria-label="Maintenance">
            <h3 className="mb-2 font-semibold">Maintenance</h3>
            {maint.length === 0 ? <p className="text-muted-foreground">No maintenance scheduled.</p> : (
              <ul className="mb-3 space-y-1 text-xs">
                {maint.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span>{m.title ?? m.kind} · {m.done_at ? `done ${new Date(m.done_at).toLocaleDateString()}` : m.due_at ? `due ${new Date(m.due_at).toLocaleDateString()}` : "unscheduled"}{m.overdue && <span className="ml-1 text-destructive">overdue</span>}</span>
                    {!m.done_at && <Button size="sm" variant="outline" touch onClick={() => void post(`/api/assets/maintenance/${m.id}`, {}, "Marked done")}>Done</Button>}
                  </li>
                ))}
              </ul>
            )}
            {!disposed && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Field label="Kind">
                  <Select value={mKind} onChange={(e) => setMKind(e.target.value)}>
                    <option value="preventive">Preventive</option>
                    <option value="inspection">Inspection</option>
                    <option value="repair">Repair</option>
                  </Select>
                </Field>
                <Field label="Title"><Input value={mTitle} onChange={(e) => setMTitle(e.target.value)} /></Field>
                <Field label="Due"><Input type="date" value={mDue} onChange={(e) => setMDue(e.target.value)} /></Field>
                <Field label="Repeat every (days)"><Input type="number" min={1} inputMode="numeric" value={mEvery} onChange={(e) => setMEvery(e.target.value)} /></Field>
                <Button data-creates size="sm" touch className="col-span-2 w-fit" disabled={!mDue} onClick={() => void post(`/api/assets/${asset.id}/maintenance`, { kind: mKind, title: mTitle || null, due_at: new Date(`${mDue}T09:00:00`).toISOString(), interval_days: mEvery ? Math.trunc(Number(mEvery)) : null }, "Maintenance scheduled").then(() => { setMDue(""); setMTitle(""); })}>Schedule</Button>
              </div>
            )}
          </section>
          {!disposed ? (
            <section aria-label="Sell or scrap" className="rounded-md border border-border p-3">
              <h3 className="mb-2 font-semibold">Sell or scrap this asset</h3>
              <div className="flex flex-wrap items-end gap-2">
                <Field label={`Amount received (${asset.currency})`}><Input type="number" min={0} step={minorStep(asset.currency)} inputMode="decimal" value={proceeds} onChange={(e) => setProceeds(e.target.value)} /></Field>
                <Button variant="destructive" size="sm" touch onClick={async () => { if (await confirmDialog({ title: "Sell or scrap this asset?", body: "This cannot be undone. Depreciation stops and the register shows the gain or loss.", tone: "danger", confirmLabel: "Mark as gone" })) void post(`/api/assets/${asset.id}/dispose`, { proceeds_minor: toMinor(proceeds, asset.currency) }, "Asset marked as sold or scrapped"); }}>Mark as sold or scrapped</Button>
              </div>
            </section>
          ) : (
            <p className="text-muted-foreground">Sold or scrapped {asset.disposed_at ? new Date(asset.disposed_at).toLocaleDateString() : ""} for {fmtMoney(asset.disposal_proceeds_minor ?? 0, asset.currency)} (cost {minorToText(asset.cost_minor, asset.currency)}).</p>
          )}
        </div>
      )}
    </SideDrawer>
  );
}
