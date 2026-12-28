"use client";

import { useCallback, useEffect, useState } from "react";
import { Gauge, Plus } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { ACTIVITY_SIGNALS, FIT_FIELDS, FIT_OPS } from "@/lib/sales/types.shared";
import type { ActivitySignal, FitField, FitOp, LeadScoreDTO, ScoreRule, ScoreRuleInput, ScoringSettings } from "@/lib/sales/types";
import { errorText, type Notice, type SalesMeta } from "./shared";

interface Data {
  settings: ScoringSettings;
  rules: ScoreRule[];
  leads: LeadScoreDTO[];
}

const FIT_LABEL: Record<FitField, string> = { email_domain: "Email domain", phone: "Phone", company: "Company", role: "Job title", lifecycle: "Lifecycle", tag: "Tag", language: "Language" };
const OP_LABEL: Record<FitOp, string> = { is: "is", is_not: "is not", contains: "contains", set: "is filled in", not_set: "is empty" };
const SIGNAL_LABEL: Record<ActivitySignal, string> = {
  form_submitted: "Sent a form", booking_made: "Made a booking", booking_no_show: "Missed a booking", quote_accepted: "Accepted a quote", quote_declined: "Declined a quote", invoice_paid: "Paid an invoice",
  email_opened: "Opened an email", email_clicked: "Clicked an email", message_received: "Wrote a message", ticket_opened: "Opened a ticket", activity_logged: "Activity logged", unsubscribed: "Unsubscribed",
};
const BAND_TONE = { qualified: "success", warm: "warning", cold: "neutral" } as const;
const BAND_LABEL = { qualified: "Qualified", warm: "Warm", cold: "Cold" } as const;

/** Lead scores with the reasons behind them, the rules, and who gets qualified leads. */
export function ScoringTab({ meta, notify }: { meta: SalesMeta; notify: (n: Notice) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [s, setS] = useState<ScoringSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<ScoreRule | "new" | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const d = await api<Data>("/api/sales/scoring");
      setData(d);
      setS(d.settings);
    } catch (e) {
      setError(errorText(e, "Could not load scoring"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data || !s) return <Loading label="Loading scores…" />;
  const edit = meta.can.edit;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api<{ settings: ScoringSettings; leads: LeadScoreDTO[] }>("/api/sales/scoring", { method: "PUT", body: JSON.stringify(s) });
      setS(r.settings);
      setData((d) => (d ? { ...d, settings: r.settings, leads: r.leads } : d));
      notify({ tone: "success", text: "Scoring saved." });
    } catch (err) {
      notify({ tone: "error", text: errorText(err, "Could not save") });
    } finally {
      setBusy(false);
    }
  }
  async function owner(l: LeadScoreDTO, id: string) {
    try {
      const r = await api<{ lead: LeadScoreDTO }>(`/api/sales/scoring/leads/${l.contact_id}`, { method: "PATCH", body: JSON.stringify({ owner_user_id: id || null }) });
      setData((d) => (d ? { ...d, leads: d.leads.map((x) => (x.contact_id === l.contact_id ? r.lead : x)) } : d));
    } catch (err) {
      notify({ tone: "error", text: errorText(err, "Could not change the owner") });
    }
  }
  async function removeRule(r: ScoreRule) {
    if (!(await confirmDialog({ title: `Delete "${r.label}"?`, body: "Scores are worked out again without it.", confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      const out = await api<{ rules: ScoreRule[] }>(`/api/sales/scoring/rules/${encodeURIComponent(r.id)}`, { method: "DELETE" });
      setData((d) => (d ? { ...d, rules: out.rules } : d));
    } catch (err) {
      notify({ tone: "error", text: errorText(err, "Could not delete the rule") });
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <section aria-labelledby="score-leads" className="min-w-0 space-y-3">
        <h3 id="score-leads" className="font-semibold">Leads by score</h3>
        {!data.settings.enabled ? (
          <Empty icon={<Gauge className="h-5 w-5" aria-hidden />} title="Scoring is off" text="Turn it on to rank contacts by who they are and what they do." />
        ) : data.leads.length === 0 ? (
          <Empty icon={<Gauge className="h-5 w-5" aria-hidden />} title="No scores yet" text="Scores appear after background work next runs." />
        ) : (
          <ul className="space-y-2">
            {data.leads.map((l) => (
              <li key={l.contact_id} className="rounded-md border border-border bg-card p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-lg font-semibold tabular-nums">{l.score}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{l.contact_name ?? "Contact"}{l.contact_email && <span className="font-normal text-muted-foreground"> · {l.contact_email}</span>}</span>
                  <Pill tone={BAND_TONE[l.band]}>{BAND_LABEL[l.band]}</Pill>
                  {edit && (
                    <Select aria-label={`Owner of ${l.contact_name ?? "contact"}`} value={l.owner_user_id ?? ""} onChange={(e) => void owner(l, e.target.value)} className="w-40">
                      <option value="">No owner</option>
                      {meta.members.map((m) => <option key={m.user_id} value={m.user_id}>{m.label}</option>)}
                    </Select>
                  )}
                </div>
                <details className="mt-1">
                  <summary className="min-h-11 cursor-pointer text-xs text-muted-foreground sm:min-h-0">Fit {l.fit_score}, activity {l.activity_score}. Why this score</summary>
                  <ul className="mt-1 space-y-0.5 text-xs">
                    {l.breakdown.map((p) => <li key={p.rule_id} className="flex justify-between gap-3"><span>{p.label}{p.count && p.count > 1 ? ` (${p.count} times)` : ""}{p.last_at ? `, last ${new Date(p.last_at).toLocaleDateString()}` : ""}{p.capped ? ", at its limit" : ""}</span><span className="tabular-nums">{p.points > 0 ? "+" : ""}{p.points}</span></li>)}
                    {l.breakdown.length === 0 && <li>No rule matched.</li>}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="space-y-6">
        <form onSubmit={save} className="space-y-3 rounded-lg border border-border bg-card p-4" aria-label="Scoring settings">
          <Checkbox checked={s.enabled} disabled={!edit} onChange={(e) => setS({ ...s, enabled: e.target.checked })} label="Score contacts" />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Warm from"><Input type="number" min={1} max={100} value={s.warm_at} disabled={!edit} onChange={(e) => setS({ ...s, warm_at: Number(e.target.value) || 1 })} /></Field>
            <Field label="Qualified from"><Input type="number" min={1} max={100} value={s.qualified_at} disabled={!edit} onChange={(e) => setS({ ...s, qualified_at: Number(e.target.value) || 1 })} /></Field>
          </div>
          <Checkbox checked={s.auto_assign} disabled={!edit} onChange={(e) => setS({ ...s, auto_assign: e.target.checked })} label="Give qualified leads to the next person" />
          {s.auto_assign && (
            <fieldset>
              <legend className="text-sm font-medium">Who takes turns</legend>
              <p className="text-xs text-muted-foreground">People on leave, or off shift when others are on, are skipped.</p>
              {meta.members.map((m) => <div key={m.user_id}><Checkbox checked={s.pool.includes(m.user_id)} disabled={!edit} onChange={(e) => setS({ ...s, pool: e.target.checked ? [...s.pool, m.user_id] : s.pool.filter((x) => x !== m.user_id) })} label={m.label} /></div>)}
            </fieldset>
          )}
          {edit && <Button type="submit" touch disabled={busy}>{busy ? "Saving…" : "Save"}</Button>}
        </form>
        <section aria-labelledby="score-rules" className="space-y-2 rounded-lg border border-border bg-card p-4">
          <div className="flex items-center justify-between gap-2">
            <h3 id="score-rules" className="font-semibold">Rules</h3>
            {edit && <Button variant="outline" size="sm" touch onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> Add</Button>}
          </div>
          <ul className="divide-y divide-border text-sm">
            {data.rules.map((r) => (
              <li key={r.id} className="py-2">
                <div className="flex justify-between gap-2"><span className={r.active ? "" : "opacity-60"}>{r.label}{r.active ? "" : " (off)"}</span><span className="tabular-nums">{r.points > 0 ? "+" : ""}{r.points}</span></div>
                <p className="text-xs text-muted-foreground">{r.kind === "fit" ? `${FIT_LABEL[r.signal as FitField]} ${OP_LABEL[r.op ?? "set"]}${r.value ? ` ${r.value}` : ""}` : `${SIGNAL_LABEL[r.signal as ActivitySignal]}${r.half_life_days ? `, halves every ${r.half_life_days} days` : ", does not fade"}${r.max_points ? `, up to ${r.max_points}` : ""}`}</p>
                {edit && <div className="mt-1 flex gap-2"><Button variant="ghost" size="sm" touch onClick={() => setEditing(r)} aria-label={`Edit ${r.label}`}>Edit</Button><Button variant="ghost" size="sm" touch onClick={() => void removeRule(r)} aria-label={`Delete ${r.label}`}>Delete</Button></div>}
              </li>
            ))}
          </ul>
        </section>
      </div>
      {editing && <RuleDialog rule={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={(rules) => { setEditing(null); setData((d) => (d ? { ...d, rules } : d)); notify({ tone: "success", text: "Rule saved. Scores update shortly." }); }} />}
    </div>
  );
}

function RuleDialog({ rule, onClose, onSaved }: { rule: ScoreRule | null; onClose: () => void; onSaved: (r: ScoreRule[]) => void }) {
  const [r, setR] = useState<ScoreRuleInput>(rule ?? { label: "", kind: "activity", signal: "form_submitted", op: null, value: null, points: 10, half_life_days: 30, max_points: null, active: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: ScoreRuleInput = { label: r.label.trim(), kind: r.kind, signal: r.signal, op: r.kind === "fit" ? r.op : null, value: r.kind === "fit" ? r.value : null, points: r.points, half_life_days: r.kind === "activity" ? r.half_life_days : null, max_points: r.kind === "activity" ? r.max_points : null, active: r.active };
    try {
      const out = rule ? await api<{ rules: ScoreRule[] }>(`/api/sales/scoring/rules/${encodeURIComponent(rule.id)}`, { method: "PATCH", body: JSON.stringify(body) }) : await api<{ rules: ScoreRule[] }>("/api/sales/scoring/rules", { method: "POST", body: JSON.stringify(body) });
      onSaved(out.rules);
    } catch (err) {
      setError(errorText(err, "Could not save the rule"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title={rule ? "Edit rule" : "New rule"} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Name" required><Input value={r.label} onChange={(e) => setR({ ...r, label: e.target.value })} required maxLength={120} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="About"><Select value={r.kind} onChange={(e) => setR(e.target.value === "fit" ? { ...r, kind: "fit", signal: "company", op: "set", value: null } : { ...r, kind: "activity", signal: "form_submitted", op: null, value: null })}><option value="fit">Who they are</option><option value="activity">What they did</option></Select></Field>
          <Field label="Points" hint="Below zero takes points away."><Input type="number" min={-100} max={100} value={r.points} onChange={(e) => setR({ ...r, points: Math.round(Number(e.target.value) || 0) })} /></Field>
        </div>
        {r.kind === "fit" ? (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Field"><Select value={r.signal} onChange={(e) => setR({ ...r, signal: e.target.value })}>{FIT_FIELDS.map((f) => <option key={f} value={f}>{FIT_LABEL[f]}</option>)}</Select></Field>
            <Field label="Rule"><Select value={r.op ?? "set"} onChange={(e) => setR({ ...r, op: e.target.value as FitOp })}>{FIT_OPS.map((o) => <option key={o} value={o}>{OP_LABEL[o]}</option>)}</Select></Field>
            {r.op !== "set" && r.op !== "not_set" && <Field label="Value" hint="Several with commas."><Input value={r.value ?? ""} onChange={(e) => setR({ ...r, value: e.target.value })} maxLength={120} /></Field>}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Activity"><Select value={r.signal} onChange={(e) => setR({ ...r, signal: e.target.value })}>{ACTIVITY_SIGNALS.map((a) => <option key={a} value={a}>{SIGNAL_LABEL[a]}</option>)}</Select></Field>
            <Field label="Halves every (days)" hint="Blank never fades."><Input type="number" min={1} max={730} value={r.half_life_days ?? ""} onChange={(e) => setR({ ...r, half_life_days: e.target.value ? Math.round(Number(e.target.value)) : null })} /></Field>
            <Field label="Most points"><Input type="number" min={1} max={100} value={r.max_points ?? ""} onChange={(e) => setR({ ...r, max_points: e.target.value ? Math.round(Number(e.target.value)) : null })} /></Field>
          </div>
        )}
        <Checkbox checked={r.active} onChange={(e) => setR({ ...r, active: e.target.checked })} label="Use this rule" />
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !r.label.trim()}>{busy ? "Saving…" : "Save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
