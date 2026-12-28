"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { api } from "@/components/finance/shared";
import { DISTANCE_UNITS, VEHICLE_TYPES } from "@/lib/spend/types.shared";
import type { PolicyConfig, PolicyDTO } from "@/lib/spend/types";
import { minorDigitsFor } from "@/lib/money/minor";
import { rescalePolicy } from "@/lib/spend/pure";
import { minorToInput, parseMoneyInput } from "./shared";

interface PolicyResponse {
  policy: PolicyDTO;
  can_edit: boolean;
  approvers?: Array<{ user_id: string; role: string; label: string }>;
  staff?: Array<{ id: string; display_name: string; manager_id: string | null; has_login: boolean }>;
}

const limitInput = (v: number | null | undefined, ccy: string) => minorToInput(v ?? null, ccy);
const parseLimit = (v: string, ccy: string): number | null => (v.trim() === "" ? null : parseMoneyInput(v, ccy));

function ApproverPicker({ id, label, value, options, onChange }: { id: string; label: string; value: string[]; options: NonNullable<PolicyResponse["approvers"]>; onChange: (v: string[]) => void }) {
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1 text-xs font-medium">{label}</legend>
      {options.length === 0 ? (
        <p className="text-xs text-muted-foreground">No team members with a login yet.</p>
      ) : (
        <div className="flex flex-wrap gap-x-4">
          {options.map((o) => (
            <Checkbox
              key={o.user_id}
              id={`${id}-${o.user_id}`}
              label={`${o.label} (${o.role})`}
              checked={value.includes(o.user_id)}
              onChange={(e) => onChange(e.target.checked ? [...value, o.user_id] : value.filter((x) => x !== o.user_id))}
            />
          ))}
        </div>
      )}
    </fieldset>
  );
}

export function PolicyEditor() {
  const [data, setData] = useState<PolicyResponse | null>(null);
  const [cfg, setCfg] = useState<PolicyConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<PolicyResponse>("/api/spend/policy");
      setData(r);
      setCfg(r.policy.config);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the policy");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data || !cfg) return <Loading label="Loading policy…" />;
  const set = (patch: Partial<PolicyConfig>) => setCfg({ ...cfg, ...patch });
  const approvers = data.approvers ?? [];

  async function save() {
    if (!cfg) return;
    setBusy(true);
    setNotice(null);
    try {
      const r = await api<{ policy: PolicyDTO }>("/api/spend/policy", { method: "PUT", body: JSON.stringify({ config: cfg }) });
      setCfg(r.policy.config);
      setNotice({ tone: "success", text: "Policy saved. It applies to drafts and new submissions." });
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not save" });
    } finally {
      setBusy(false);
    }
  }

  async function setManager(staffId: string, managerId: string) {
    try {
      await api("/api/spend/managers", { method: "PUT", body: JSON.stringify({ staff_id: staffId, manager_id: managerId || null }) });
      setData((d) => (d ? { ...d, staff: d.staff?.map((s) => (s.id === staffId ? { ...s, manager_id: managerId || null } : s)) } : d));
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not set the manager" });
    }
  }

  return (
    <div className="space-y-5">
      {notice && (
        <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}

      <section aria-labelledby="pol-general" className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <h3 id="pol-general" className="text-sm font-semibold">
          General
        </h3>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Claim currency">
            <Input id="pol-ccy" value={cfg.currency} maxLength={3} onChange={(e) => { const ccy = e.target.value.toUpperCase(); set({ ...rescalePolicy(cfg, minorDigitsFor(cfg.currency), minorDigitsFor(ccy)), currency: ccy }); }} />
          </Field>
          <Field label="Receipt required above" hint="0 = always">
            <Input id="pol-receipt" inputMode="decimal" value={minorToInput(cfg.receipt_required_above_minor, cfg.currency)} onChange={(e) => set({ receipt_required_above_minor: parseMoneyInput(e.target.value, cfg.currency) ?? 0 })} />
          </Field>
          <Field label="Remind about drafts after (days)">
            <Input id="pol-remind" inputMode="numeric" value={String(cfg.draft_reminder_days)} onChange={(e) => set({ draft_reminder_days: Math.max(1, Math.min(90, Number(e.target.value) || 1)) })} />
          </Field>
        </div>
        <Checkbox label="Flag weekend spend" checked={cfg.flag_weekend} onChange={(e) => set({ flag_weekend: e.target.checked })} />
      </section>

      <section aria-labelledby="pol-cats" className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <h3 id="pol-cats" className="text-sm font-semibold">
          Allowed categories and limits
        </h3>
        <p className="text-xs text-muted-foreground">Leave a limit empty for none. Anything not listed here is refused on submit.</p>
        <ul className="space-y-3">
          {cfg.categories.map((c, idx) => {
            const upd = (patch: Partial<typeof c>) => set({ categories: cfg.categories.map((x, i) => (i === idx ? { ...x, ...patch } : x)) });
            return (
              <li key={`${c.key}-${idx}`} className="grid grid-cols-2 gap-2 rounded-lg border border-border p-2 sm:grid-cols-6">
                <Field label="Key">
                  <Input id={`cat-key-${idx}`} value={c.key} maxLength={40} onChange={(e) => upd({ key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} />
                </Field>
                <Field label="Label">
                  <Input id={`cat-label-${idx}`} value={c.label} maxLength={80} onChange={(e) => upd({ label: e.target.value })} />
                </Field>
                <Field label="Per claim">
                  <Input id={`cat-claim-${idx}`} inputMode="decimal" value={limitInput(c.per_claim_limit_minor, cfg.currency)} onChange={(e) => upd({ per_claim_limit_minor: parseLimit(e.target.value, cfg.currency) })} />
                </Field>
                <Field label="Per day">
                  <Input id={`cat-day-${idx}`} inputMode="decimal" value={limitInput(c.per_day_limit_minor, cfg.currency)} onChange={(e) => upd({ per_day_limit_minor: parseLimit(e.target.value, cfg.currency) })} />
                </Field>
                <Field label="Per month">
                  <Input id={`cat-month-${idx}`} inputMode="decimal" value={limitInput(c.per_month_limit_minor, cfg.currency)} onChange={(e) => upd({ per_month_limit_minor: parseLimit(e.target.value, cfg.currency) })} />
                </Field>
                <div className="flex items-end">
                  <Button type="button" variant="ghost" size="icon" touch aria-label={`Remove ${c.label}`} disabled={cfg.categories.length <= 1} onClick={() => set({ categories: cfg.categories.filter((_, i) => i !== idx) })}>
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
        <Button type="button" variant="outline" size="sm" onClick={() => set({ categories: [...cfg.categories, { key: `category_${cfg.categories.length + 1}`, label: "New category" }] })}>
          <Plus className="h-4 w-4" aria-hidden /> Add category
        </Button>
      </section>

      <section aria-labelledby="pol-mileage" className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <h3 id="pol-mileage" className="text-sm font-semibold">
          Mileage and per diem
        </h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-6">
          <Field label="Unit">
            <Select id="pol-unit" value={cfg.mileage.unit} onChange={(e) => set({ mileage: { ...cfg.mileage, unit: e.target.value as PolicyConfig["mileage"]["unit"] } })}>
              {DISTANCE_UNITS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </Select>
          </Field>
          {VEHICLE_TYPES.map((v) => (
            <Field key={v} label={`${v.replace("_", " ")} (¢/${cfg.mileage.unit})`} hint="Empty = not allowed">
              <Input
                id={`pol-rate-${v}`}
                inputMode="decimal"
                value={cfg.mileage.rates[v] === undefined ? "" : String(cfg.mileage.rates[v])}
                onChange={(e) => {
                  const rates = { ...cfg.mileage.rates };
                  const n = Number(e.target.value);
                  if (e.target.value.trim() === "" || !Number.isFinite(n)) delete rates[v];
                  else rates[v] = n;
                  set({ mileage: { ...cfg.mileage, rates } });
                }}
              />
            </Field>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Field label="Default daily per diem">
            <Input id="pol-pd" inputMode="decimal" value={minorToInput(cfg.per_diem.default_daily_minor, cfg.currency)} onChange={(e) => set({ per_diem: { ...cfg.per_diem, default_daily_minor: parseMoneyInput(e.target.value, cfg.currency) ?? 0 } })} />
          </Field>
          <Field label="Travel days paid at (%)">
            <Input id="pol-pd-pct" inputMode="numeric" value={String(cfg.per_diem.travel_day_pct)} onChange={(e) => set({ per_diem: { ...cfg.per_diem, travel_day_pct: Math.max(0, Math.min(100, Number(e.target.value) || 0)) } })} />
          </Field>
        </div>
        <ul className="space-y-2">
          {cfg.per_diem.rates.map((r, idx) => (
            <li key={idx} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
              <Field label="Destination">
                <Input id={`pd-dest-${idx}`} value={r.destination} maxLength={80} onChange={(e) => set({ per_diem: { ...cfg.per_diem, rates: cfg.per_diem.rates.map((x, i) => (i === idx ? { ...x, destination: e.target.value } : x)) } })} />
              </Field>
              <Field label="Daily rate">
                <Input id={`pd-rate-${idx}`} inputMode="decimal" value={minorToInput(r.daily_minor, cfg.currency)} onChange={(e) => set({ per_diem: { ...cfg.per_diem, rates: cfg.per_diem.rates.map((x, i) => (i === idx ? { ...x, daily_minor: parseMoneyInput(e.target.value, cfg.currency) ?? 0 } : x)) } })} />
              </Field>
              <Button type="button" variant="ghost" size="icon" touch aria-label={`Remove ${r.destination || "destination"}`} onClick={() => set({ per_diem: { ...cfg.per_diem, rates: cfg.per_diem.rates.filter((_, i) => i !== idx) } })}>
                <Trash2 className="h-4 w-4" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
        <Button type="button" variant="outline" size="sm" onClick={() => set({ per_diem: { ...cfg.per_diem, rates: [...cfg.per_diem.rates, { destination: "", daily_minor: 0 }] } })}>
          <Plus className="h-4 w-4" aria-hidden /> Add destination
        </Button>
      </section>

      <section aria-labelledby="pol-approval" className="space-y-3 rounded-2xl border border-border bg-card p-4">
        <h3 id="pol-approval" className="text-sm font-semibold">
          Approvals
        </h3>
        <p className="text-xs text-muted-foreground">Claims go to the person&apos;s line manager first. Without one, they go to the approvers below (or anyone who can edit billing when nobody is picked).</p>
        <ApproverPicker id="pol-appr" label="Approvers" value={cfg.approval.approver_user_ids} options={approvers} onChange={(v) => set({ approval: { ...cfg.approval, approver_user_ids: v } })} />
        <ul className="space-y-3">
          {cfg.approval.escalations.map((e, idx) => (
            <li key={idx} className="space-y-2 rounded-lg border border-border p-2">
              <div className="flex items-end gap-2">
                <Field label={`Escalation ${idx + 1}: claims above`} className="w-48">
                  <Input id={`esc-${idx}`} inputMode="decimal" value={minorToInput(e.above_minor, cfg.currency)} onChange={(ev) => set({ approval: { ...cfg.approval, escalations: cfg.approval.escalations.map((x, i) => (i === idx ? { ...x, above_minor: parseMoneyInput(ev.target.value, cfg.currency) ?? 0 } : x)) } })} />
                </Field>
                <Button type="button" variant="ghost" size="icon" touch aria-label={`Remove escalation ${idx + 1}`} onClick={() => set({ approval: { ...cfg.approval, escalations: cfg.approval.escalations.filter((_, i) => i !== idx) } })}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </div>
              <ApproverPicker id={`esc-appr-${idx}`} label="Also needs approval from" value={e.approver_user_ids} options={approvers} onChange={(v) => set({ approval: { ...cfg.approval, escalations: cfg.approval.escalations.map((x, i) => (i === idx ? { ...x, approver_user_ids: v } : x)) } })} />
            </li>
          ))}
        </ul>
        <Button type="button" variant="outline" size="sm" disabled={approvers.length === 0} onClick={() => set({ approval: { ...cfg.approval, escalations: [...cfg.approval.escalations, { above_minor: 100000, approver_user_ids: approvers.slice(0, 1).map((a) => a.user_id) }] } })}>
          <Plus className="h-4 w-4" aria-hidden /> Add escalation
        </Button>
        <Checkbox label="Finance gives the final approval" checked={cfg.approval.finance_approval} onChange={(e) => set({ approval: { ...cfg.approval, finance_approval: e.target.checked } })} />
        {cfg.approval.finance_approval && <ApproverPicker id="pol-fin" label="Finance approvers (none = anyone who can edit billing)" value={cfg.approval.finance_user_ids} options={approvers} onChange={(v) => set({ approval: { ...cfg.approval, finance_user_ids: v } })} />}
        <Field label="Escalate undecided claims after (days)" className="w-64">
          <Input id="pol-esc-days" inputMode="numeric" value={String(cfg.approval.escalate_after_days)} onChange={(e) => set({ approval: { ...cfg.approval, escalate_after_days: Math.max(1, Math.min(60, Number(e.target.value) || 1)) } })} />
        </Field>
      </section>

      <div className="flex justify-end">
        <Button type="button" touch disabled={busy} onClick={() => void save()}>
          {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Save policy
        </Button>
      </div>

      {data.staff && data.staff.length > 0 && (
        <section aria-labelledby="pol-managers" className="space-y-2 rounded-2xl border border-border bg-card p-4">
          <h3 id="pol-managers" className="text-sm font-semibold">
            Line managers
          </h3>
          <p className="text-xs text-muted-foreground">A manager needs a login (a staff profile linked to a team member) to approve. Saved immediately.</p>
          <ul className="space-y-2">
            {data.staff.map((s) => (
              <li key={s.id} className="grid grid-cols-1 items-center gap-1 sm:grid-cols-2">
                <span className="text-sm">{s.display_name}</span>
                <Select id={`mgr-${s.id}`} aria-label={`Manager of ${s.display_name}`} value={s.manager_id ?? ""} onChange={(e) => void setManager(s.id, e.target.value)}>
                  <option value="">No manager</option>
                  {data.staff
                    ?.filter((m) => m.id !== s.id)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.display_name}
                        {m.has_login ? "" : " (no login)"}
                      </option>
                    ))}
                </Select>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
