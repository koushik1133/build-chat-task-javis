"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarClock, CheckCircle2, FileText, ShieldAlert, XCircle } from "lucide-react";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/dialog";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { RecordPicker, useRecordNames } from "@/components/ui/record-picker";
import { Pill, StatusPill } from "@/components/ui/pill";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { fmtDate, fmtMoney } from "@/lib/money/format";
import { cn } from "@/lib/utils";
import type { ContractDetail } from "@/lib/contracts/lifecycle";
import type { RiskFlag } from "@/lib/contracts/pure";
import { CONTRACT_TYPE_LABELS, OBLIGATION_KINDS, type ContractTemplateDTO, type ObligationDTO } from "@/lib/contracts/types";
import { ContractStatusPill, errText, inputToMinor, memberLabel, minorToInput, useMembers, type Notify } from "./shared";

type Section = "summary" | "versions" | "approvals" | "obligations" | "related" | "activity";
const SECTIONS: ReadonlyArray<{ id: Section; label: string }> = [
  { id: "summary", label: "Summary" },
  { id: "versions", label: "Versions" },
  { id: "approvals", label: "Approvals" },
  { id: "obligations", label: "Key dates" },
  { id: "related", label: "Related" },
  { id: "activity", label: "Activity" },
];

export function ContractDrawer({ id, onClose, onChanged, notify }: { id: string; onClose: () => void; onChanged: () => void; notify: Notify }) {
  const [detail, setDetail] = useState<ContractDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("summary");
  const [busy, setBusy] = useState(false);
  const { members, me, role } = useMembers();

  const load = useCallback(async () => {
    setError(null);
    try {
      setDetail(await api<ContractDetail>(`/api/contracts/${id}`));
    } catch (e) {
      setError(errText(e, "Could not load the contract"));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function act(body: Record<string, unknown>, ok: string): Promise<boolean> {
    setBusy(true);
    try {
      await api(`/api/contracts/${id}/actions`, { method: "POST", body: JSON.stringify(body) });
      notify({ tone: "success", text: ok });
      await load();
      onChanged();
      return true;
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  const c = detail?.contract;
  return (
    <Drawer
      labelledBy="ctr-drawer-title"
      onClose={onClose}
      className="sm:max-w-2xl"
      header={
        <div className="min-w-0">
          <h2 id="ctr-drawer-title" className="truncate text-base font-semibold">{c ? c.title : "Contract"}</h2>
          {c && <p className="text-xs text-muted-foreground">{c.number} · {CONTRACT_TYPE_LABELS[c.contract_type]} · <ContractStatusPill status={c.status} /></p>}
        </div>
      }
    >
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !detail || !c ? (
        <Loading label="Loading contract…" />
      ) : (
        <div className="space-y-4">
          <Actions detail={detail} busy={busy} act={act} me={me} role={role} onReload={load} notify={notify} />
          <Tabs id="ctr-drawer" label="Contract sections" value={section} onChange={setSection} tabs={SECTIONS} className="max-w-full" />
          <TabPanel id="ctr-drawer" value={section}>
            {section === "summary" && <Summary detail={detail} members={members} me={me} />}
            {section === "versions" && <Versions detail={detail} />}
            {section === "approvals" && <Approvals detail={detail} members={members} me={me} role={role} onDecided={async () => { await load(); onChanged(); }} notify={notify} />}
            {section === "obligations" && <Obligations detail={detail} onChanged={load} notify={notify} />}
            {section === "related" && <Related detail={detail} />}
            {section === "activity" && <Activity detail={detail} members={members} me={me} />}
          </TabPanel>
        </div>
      )}
    </Drawer>
  );
}

/* ─── actions ─────────────────────────────────────────────────────────── */

function Actions({ detail, busy, act, me, role, onReload, notify }: { detail: ContractDetail; busy: boolean; act: (b: Record<string, unknown>, ok: string) => Promise<boolean>; me: string | null; role: string | null; onReload: () => Promise<void>; notify: Notify }) {
  const c = detail.contract;
  const [panel, setPanel] = useState<"none" | "generate" | "renew" | "terminate" | "billing" | "risk">("none");
  const pendingMine = detail.approvals.some((a) => a.round === c.approval_round && a.status === "pending" && (a.approver_user_id === me || role === "owner"));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {c.status === "draft" && <Button size="sm" touch variant="outline" onClick={() => setPanel(panel === "generate" ? "none" : "generate")}><FileText className="h-4 w-4" aria-hidden /> {c.document_id ? "Regenerate document" : "Build document"}</Button>}
        {c.status === "draft" && c.document_id && (
          <Button size="sm" touch disabled={busy} onClick={() => void act({ action: "submit" }, detail.approval_rule ? `Sent to ${detail.approval_rule.name} for approval.` : "No approval needed: contract approved.")}>
            {detail.approval_rule ? "Submit for approval" : "Approve (no rule applies)"}
          </Button>
        )}
        {(c.status === "approved" || c.status === "in_review") && <Button size="sm" touch variant="outline" disabled={busy} onClick={() => void act({ action: "reopen" }, "Back to draft.")}>Reopen</Button>}
        {c.status === "approved" && <Button size="sm" touch disabled={busy} onClick={() => void act({ action: "send" }, "Sent for e-signature.")}>Send for signature</Button>}
        {c.status === "sent" && <Button size="sm" touch variant="outline" disabled={busy} onClick={() => void act({ action: "sync" }, "Signature status refreshed.")}>Check signatures</Button>}
        {(c.status === "active" || c.status === "expired") && <Button size="sm" touch variant="outline" onClick={() => setPanel(panel === "renew" ? "none" : "renew")}>Renew</Button>}
        {(c.status === "active" || c.status === "signed" || c.status === "renewed") && c.auto_renew && (
          <Button size="sm" touch variant="outline" disabled={busy} onClick={() => void act({ action: "let_expire" }, "Auto-renew turned off; it will expire at term end.")}>Let expire</Button>
        )}
        {(c.status === "active" || c.status === "signed" || c.status === "renewed") && <Button size="sm" touch variant="outline" onClick={() => setPanel(panel === "terminate" ? "none" : "terminate")}>Terminate</Button>}
        {c.counterparty_kind === "customer" && !["terminated", "expired"].includes(c.status) && <Button size="sm" touch variant="outline" onClick={() => setPanel(panel === "billing" ? "none" : "billing")}>Billing</Button>}
        {c.document_id && <Button size="sm" touch variant="outline" onClick={() => setPanel(panel === "risk" ? "none" : "risk")}><ShieldAlert className="h-4 w-4" aria-hidden /> Risk review</Button>}
      </div>
      {c.status === "in_review" && <Banner tone="info">{pendingMine ? "Waiting for your approval — open the Approvals section." : "Waiting for internal approval. Sending is blocked until every approver signs off."}</Banner>}
      {c.approval_status === "rejected" && c.status === "draft" && <Banner tone="warn">The last approval round was rejected. See Approvals for the comment, fix the draft and resubmit.</Banner>}
      {panel === "generate" && <GeneratePanel onDone={(ok) => { if (ok) setPanel("none"); }} act={act} busy={busy} />}
      {panel === "renew" && <RenewPanel defaultMonths={c.renewal_term_months ?? 12} value={c.value_minor} currency={c.currency} act={act} busy={busy} onDone={() => setPanel("none")} />}
      {panel === "terminate" && <TerminatePanel act={act} busy={busy} onDone={() => setPanel("none")} />}
      {panel === "billing" && <BillingPanel detail={detail} act={act} busy={busy} onDone={() => setPanel("none")} />}
      {panel === "risk" && <RiskPanel id={c.id} onSaved={onReload} notify={notify} />}
    </div>
  );
}

function GeneratePanel({ act, busy, onDone }: { act: (b: Record<string, unknown>, ok: string) => Promise<boolean>; busy: boolean; onDone: (ok: boolean) => void }) {
  const [templates, setTemplates] = useState<ContractTemplateDTO[] | null>(null);
  const [tid, setTid] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => {
    api<{ templates: ContractTemplateDTO[] }>("/api/contracts/templates").then((r) => setTemplates(r.templates)).catch(() => setTemplates([]));
  }, []);
  const t = templates?.find((x) => x.id === tid);
  if (!templates) return <Loading label="Loading templates…" />;
  if (templates.length === 0) return <Banner tone="info">Create a template under the Templates tab first.</Banner>;
  return (
    <form
      className="space-y-3 rounded-lg border border-border p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        onDone(await act({ action: "generate_document", template_id: tid, merge_data: values }, "Document assembled from the template."));
      }}
    >
      <Field label="Template" required>
        <Select value={tid} onChange={(e) => setTid(e.target.value)} required>
          <option value="">Choose…</option>
          {templates.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.clause_ids.length} clauses)</option>)}
        </Select>
      </Field>
      {t?.fields.filter((f) => f.source === "custom").map((f) => (
        <Field key={f.key} label={f.label} required={f.required}>
          <Input value={values[f.key] ?? ""} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} required={f.required} maxLength={2000} />
        </Field>
      ))}
      <p className="text-xs text-muted-foreground">Contract, counterparty and organisation fields fill automatically.</p>
      <Button type="submit" size="sm" touch disabled={busy || !tid}>Build document</Button>
    </form>
  );
}

function RenewPanel({ defaultMonths, value, currency, act, busy, onDone }: { defaultMonths: number; value: number; currency: string; act: (b: Record<string, unknown>, ok: string) => Promise<boolean>; busy: boolean; onDone: () => void }) {
  const [months, setMonths] = useState(String(defaultMonths));
  const [amount, setAmount] = useState(minorToInput(value, currency));
  return (
    <form className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-3" onSubmit={async (e) => { e.preventDefault(); if (await act({ action: "renew", term_months: Number(months) || 12, value_minor: inputToMinor(amount, currency) }, "Renewed into the next term.")) onDone(); }}>
      <Field label="New term (months)"><Input type="number" min={1} max={120} value={months} onChange={(e) => setMonths(e.target.value)} /></Field>
      <Field label={`Value (${currency})`}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
      <div className="flex items-end"><Button type="submit" size="sm" touch disabled={busy}>Confirm renewal</Button></div>
    </form>
  );
}

function TerminatePanel({ act, busy, onDone }: { act: (b: Record<string, unknown>, ok: string) => Promise<boolean>; busy: boolean; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [date, setDate] = useState("");
  return (
    <form
      className="space-y-3 rounded-lg border border-destructive/40 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await confirmDialog({ title: "Terminate this contract?", body: "Open key dates are waived and a linked billing schedule is paused. This cannot be undone.", confirmLabel: "Terminate", tone: "danger" });
        if (ok && (await act({ action: "terminate", reason: reason.trim(), effective_date: date || null }, "Contract terminated."))) onDone();
      }}
    >
      <Field label="Reason" required><Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} required minLength={3} maxLength={2000} /></Field>
      <Field label="Effective date" hint="Optional; becomes the end date"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <Button type="submit" size="sm" variant="destructive" touch disabled={busy || reason.trim().length < 3}>Terminate</Button>
    </form>
  );
}

function BillingPanel({ detail, act, busy, onDone }: { detail: ContractDetail; act: (b: Record<string, unknown>, ok: string) => Promise<boolean>; busy: boolean; onDone: () => void }) {
  const c = detail.contract;
  const [amount, setAmount] = useState(minorToInput(Math.round((c.value_minor || 0) / 12), c.currency));
  const [interval, setIntervalV] = useState("monthly");
  const [kind, setKind] = useState<"schedule" | "membership">("schedule");
  const [ref, setRef] = useState("");
  const linkedKind = c.billing_kind === "membership" ? "membership" : "schedule";
  const names = useRecordNames(c.billing_ref_id ? [{ kind: linkedKind, id: c.billing_ref_id }] : []);
  if (c.billing_ref_id) {
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3 text-sm">
        <span>Linked {c.billing_kind === "schedule" ? "recurring invoice schedule" : "membership"} <strong className="font-medium">{names[`${linkedKind}:${c.billing_ref_id}`] ?? ""}</strong></span>
        <Button size="sm" variant="outline" touch disabled={busy} onClick={async () => { if (await act({ action: "link_billing", billing_kind: null, billing_ref_id: null }, "Billing unlinked.")) onDone(); }}>Unlink</Button>
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <form className="grid gap-3 sm:grid-cols-3" onSubmit={async (e) => { e.preventDefault(); if (await act({ action: "create_schedule", amount_minor: inputToMinor(amount, c.currency), interval, auto_send: false }, "Recurring invoices scheduled for the term.")) onDone(); }}>
        <Field label={`Amount per invoice (${c.currency})`}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label="Every">
          <Select value={interval} onChange={(e) => setIntervalV(e.target.value)}><option value="weekly">Week</option><option value="monthly">Month</option><option value="quarterly">Quarter</option><option value="yearly">Year</option></Select>
        </Field>
        <div className="flex items-end"><Button data-creates type="submit" size="sm" touch disabled={busy || inputToMinor(amount, c.currency) <= 0}>Create schedule</Button></div>
      </form>
      <form className="grid gap-3 sm:grid-cols-3" onSubmit={async (e) => { e.preventDefault(); if (await act({ action: "link_billing", billing_kind: kind, billing_ref_id: ref }, "Billing linked.")) onDone(); }}>
        <Field label="Or link existing">
          <Select value={kind} onChange={(e) => { setKind(e.target.value as typeof kind); setRef(""); }}><option value="schedule">Recurring schedule</option><option value="membership">Membership</option></Select>
        </Field>
        <Field label={kind === "schedule" ? "Which schedule" : "Which membership"}><RecordPicker kind={kind} value={ref} onChange={(next) => setRef(next)} /></Field>
        <div className="flex items-end"><Button type="submit" size="sm" variant="outline" touch disabled={busy || !ref}>Link</Button></div>
      </form>
    </div>
  );
}

function RiskPanel({ id, onSaved, notify }: { id: string; onSaved: () => Promise<void>; notify: Notify }) {
  const [flags, setFlags] = useState<RiskFlag[] | null>(null);
  const [aiUsed, setAiUsed] = useState(false);
  const [busy, setBusy] = useState(false);
  async function run(save: boolean) {
    setBusy(true);
    try {
      const r = await api<{ flags: RiskFlag[]; ai_used: boolean; notes_saved: boolean }>(`/api/contracts/${id}/risk`, { method: "POST", body: JSON.stringify({ save_notes: save }) });
      setFlags(r.flags);
      setAiUsed(r.ai_used);
      if (r.notes_saved) {
        notify({ tone: "success", text: "Risk flags saved to the contract notes as a draft." });
        await onSaved();
      }
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <p className="text-xs text-muted-foreground">Compares the document with approved library clauses and their fallback positions. Draft notes for review, not legal advice.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" touch variant="outline" disabled={busy} onClick={() => void run(false)}>Run review</Button>
        {flags && <Button size="sm" touch disabled={busy} onClick={() => void run(true)}>Save as notes</Button>}
      </div>
      {flags && (flags.length === 0 ? <p>No issues flagged{aiUsed ? "" : " (library checks only; no AI provider configured)"}.</p> : (
        <ul className="space-y-1">
          {flags.map((f, i) => (
            <li key={`${i}-${f.clause}`} className="flex gap-2">
              <Pill tone={f.severity === "high" ? "danger" : f.severity === "medium" ? "warning" : "neutral"}>{f.severity}</Pill>
              <span><span className="font-medium">{f.clause}:</span> {f.issue}{f.suggested_fallback ? <span className="block text-xs text-muted-foreground">Fallback: {f.suggested_fallback}</span> : null}</span>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

/* ─── sections ────────────────────────────────────────────────────────── */

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-b border-border/60 py-1.5 text-sm last:border-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-end font-medium">{children}</dd>
    </div>
  );
}

function Summary({ detail, members, me }: { detail: ContractDetail; members: ReturnType<typeof useMembers>["members"]; me: string | null }) {
  const c = detail.contract;
  const d = detail.document;
  return (
    <div className="space-y-4">
      <dl>
        <Row label="With"><span className="capitalize">{c.counterparty_kind}</span> · {c.counterparty_name ?? "—"}{c.counterparty_email ? <span className="block text-xs font-normal text-muted-foreground">{c.counterparty_email}</span> : null}</Row>
        <Row label="Owner">{memberLabel(members, c.owner_user_id, me)}</Row>
        <Row label="Value">{fmtMoney(c.value_minor, c.currency)}</Row>
        <Row label="Term">{c.start_date || c.end_date ? `${c.start_date ? fmtDate(c.start_date) : "Start not set"} – ${c.end_date ? fmtDate(c.end_date) : "no end date"}` : "No dates set"}</Row>
        <Row label="Renewal">{c.auto_renew ? `Auto-renews for ${c.renewal_term_months ?? 12} months` : "Manual"}{c.renewal_count ? ` · renewed ${c.renewal_count}×` : ""}</Row>
        <Row label="Notice deadline">{c.notice_deadline ? `${fmtDate(c.notice_deadline)} (${c.notice_period_days} days)` : "—"}</Row>
        <Row label="Governing law">{c.governing_law ?? "—"}</Row>
        <Row label="Tags">{c.tags.length ? c.tags.map((t) => `#${t}`).join(" ") : "—"}</Row>
        {c.termination_reason && <Row label="Terminated">{c.termination_reason}</Row>}
      </dl>
      {d ? (
        <section aria-labelledby="ctr-doc" className="rounded-lg border border-border p-3 text-sm">
          <h3 id="ctr-doc" className="mb-2 flex items-center gap-2 font-semibold"><FileText className="h-4 w-4" aria-hidden /> Document <StatusPill status={d.status} /></h3>
          <ul className="space-y-1">
            {d.signers.map((s) => <li key={s.email} className="flex justify-between gap-2"><span>{s.name} <span className="text-xs text-muted-foreground">{s.email}</span></span><StatusPill status={s.status} /></li>)}
          </ul>
          {d.pdf_hash && <p className="mt-2 break-all text-xs text-muted-foreground">Sent fingerprint (SHA-256): {d.pdf_hash}</p>}
          {d.signed_pdf_hash && <p className="break-all text-xs text-muted-foreground">Signed PDF (SHA-256): {d.signed_pdf_hash}</p>}
          <a className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline sm:min-h-0" href={`/api/documents/${d.id}/pdf`} target="_blank" rel="noopener noreferrer">Download PDF</a>
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">No document yet. Build one from a template.</p>
      )}
      {c.notes && <section aria-label="Notes" className="whitespace-pre-wrap rounded-lg bg-secondary/40 p-3 text-sm">{c.notes}</section>}
    </div>
  );
}

function Versions({ detail }: { detail: ContractDetail }) {
  if (detail.versions.length === 0) return <p className="text-sm text-muted-foreground">No versions yet.</p>;
  return (
    <ol className="space-y-2">
      {detail.versions.map((v) => (
        <li key={v.id} className="rounded-lg border border-border p-3 text-sm">
          <div className="flex justify-between gap-2"><span className="font-medium">v{v.version} · <span className="capitalize">{v.change_kind}</span></span><span className="text-xs text-muted-foreground">{fmtDate(v.created_at)}</span></div>
          {v.redline_summary && <p className="mt-1 text-muted-foreground">{v.redline_summary}</p>}
          {v.body_hash && <p className="mt-1 break-all text-[11px] text-muted-foreground">Body SHA-256 {v.body_hash}</p>}
        </li>
      ))}
    </ol>
  );
}

function Approvals({ detail, members, me, role, onDecided, notify }: { detail: ContractDetail; members: ReturnType<typeof useMembers>["members"]; me: string | null; role: string | null; onDecided: () => Promise<void>; notify: Notify }) {
  const c = detail.contract;
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = detail.approvals.find((a) => a.round === c.approval_round && a.status === "pending");
  const canDecide = Boolean(pending && c.status === "in_review" && (pending.approver_user_id === me || role === "owner"));
  async function decide(decision: "approved" | "rejected") {
    setBusy(true);
    try {
      await api(`/api/contracts/${c.id}/approvals`, { method: "POST", body: JSON.stringify({ decision, comment: comment.trim() || null }) });
      notify({ tone: "success", text: decision === "approved" ? "Approved." : "Rejected and sent back to draft." });
      setComment("");
      await onDecided();
    } catch (e) {
      notify({ tone: "error", text: errText(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      {c.status === "draft" && <p className="text-sm text-muted-foreground">{detail.approval_rule ? `Rule “${detail.approval_rule.name}” will route this to ${detail.approval_rule.approvers.length} approver(s) in order.` : "No approval rule matches this contract; submitting approves it immediately."}</p>}
      {detail.approvals.length === 0 ? <p className="text-sm text-muted-foreground">No approval history yet.</p> : (
        <ol className="space-y-2">
          {detail.approvals.map((a) => (
            <li key={a.id} className={cn("rounded-lg border border-border p-3 text-sm", a.round !== c.approval_round && "opacity-60")}>
              <div className="flex items-center justify-between gap-2">
                <span>Round {a.round} · step {a.step_index + 1}: {memberLabel(members, a.approver_user_id, me)}</span>
                <StatusPill status={a.status} map={{ approved: "success", rejected: "danger", pending: "warning", waiting: "neutral", skipped: "neutral" }} />
              </div>
              {a.comment && <p className="mt-1 text-muted-foreground">“{a.comment}”</p>}
              {a.decided_at && <p className="text-xs text-muted-foreground">{fmtDate(a.decided_at)}</p>}
            </li>
          ))}
        </ol>
      )}
      {canDecide && (
        <div className="space-y-2 rounded-lg border border-primary/40 p-3">
          <Field label="Comment" hint="Required to reject"><Textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} maxLength={2000} /></Field>
          <div className="flex gap-2">
            <Button size="sm" touch disabled={busy} onClick={() => void decide("approved")}><CheckCircle2 className="h-4 w-4" aria-hidden /> Approve</Button>
            <Button size="sm" touch variant="outline" disabled={busy || !comment.trim()} onClick={() => void decide("rejected")}><XCircle className="h-4 w-4" aria-hidden /> Reject</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Obligations({ detail, onChanged, notify }: { detail: ContractDetail; onChanged: () => Promise<void>; notify: Notify }) {
  const c = detail.contract;
  const [kind, setKind] = useState<ObligationDTO["kind"]>("deliverable");
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [remind, setRemind] = useState("14");
  const [busy, setBusy] = useState(false);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api(`/api/contracts/${c.id}/obligations`, { method: "POST", body: JSON.stringify({ kind, title: title.trim(), due_date: due || null, remind_days_before: Number(remind) || 0 }) });
      setTitle("");
      setDue("");
      await onChanged();
    } catch (err) {
      notify({ tone: "error", text: errText(err) });
    } finally {
      setBusy(false);
    }
  }
  async function setStatus(o: ObligationDTO, status: "done" | "open" | "waived") {
    try {
      await api(`/api/contracts/obligations/${o.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await onChanged();
    } catch (err) {
      notify({ tone: "error", text: errText(err) });
    }
  }
  return (
    <div className="space-y-4">
      {detail.obligations.length === 0 ? <p className="text-sm text-muted-foreground">No obligations yet. Key dates (notice, renewal, expiry) appear once the contract is signed.</p> : (
        <ol className="relative space-y-3 border-s border-border ps-4">
          {detail.obligations.map((o) => (
            <li key={o.id} className={cn("text-sm", o.status !== "open" && "opacity-60")}>
              <span className="absolute -start-1.5 mt-1.5 h-3 w-3 rounded-full border border-border bg-card" aria-hidden />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{o.title}</span>
                <span className="flex items-center gap-1">
                  <Pill tone={o.source === "system" ? "info" : o.source === "extracted" ? "violet" : "neutral"}>{o.source}</Pill>
                  <StatusPill status={o.status} map={{ open: "warning", done: "success", waived: "neutral" }} />
                </span>
              </div>
              <p className="text-xs text-muted-foreground"><CalendarClock className="me-1 inline h-3 w-3" aria-hidden />{o.due_date ? fmtDate(o.due_date) : "No date"} · <span className="capitalize">{o.kind.replace("_", " ")}</span> · remind {o.remind_days_before} days before{o.reminded_at ? " · reminded" : ""}</p>
              {o.detail && <p className="text-xs text-muted-foreground">{o.detail}</p>}
              <div className="mt-1 flex gap-2">
                {o.status === "open" ? (
                  <>
                    <Button size="sm" variant="ghost" onClick={() => void setStatus(o, "done")}>Mark done</Button>
                    <Button size="sm" variant="ghost" onClick={() => void setStatus(o, "waived")}>Waive</Button>
                  </>
                ) : <Button size="sm" variant="ghost" onClick={() => void setStatus(o, "open")}>Reopen</Button>}
              </div>
            </li>
          ))}
        </ol>
      )}
      <form onSubmit={add} className="grid gap-2 rounded-lg border border-border p-3 sm:grid-cols-4">
        <Field label="Kind">
          <Select value={kind} onChange={(e) => setKind(e.target.value as ObligationDTO["kind"])}>{OBLIGATION_KINDS.map((k) => <option key={k} value={k}>{k.replace("_", " ")}</option>)}</Select>
        </Field>
        <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={200} /></Field>
        <Field label="Due"><Input type="date" value={due} onChange={(e) => setDue(e.target.value)} /></Field>
        <Field label="Remind (days before)"><Input type="number" min={0} max={365} value={remind} onChange={(e) => setRemind(e.target.value)} /></Field>
        <div className="sm:col-span-4"><Button data-creates type="submit" size="sm" touch disabled={busy || !title.trim()}>Add obligation</Button></div>
      </form>
    </div>
  );
}

function Related({ detail }: { detail: ContractDetail }) {
  const c = detail.contract;
  return (
    <div className="space-y-4 text-sm">
      <section aria-labelledby="ctr-rel-inv">
        <h3 id="ctr-rel-inv" className="mb-1 font-semibold">Invoices</h3>
        {detail.invoices.length === 0 ? <p className="text-muted-foreground">{c.billing_ref_id ? "No invoices raised yet." : "No billing linked."}</p> : (
          <ul className="divide-y divide-border">
            {detail.invoices.map((i) => <li key={i.id} className="flex justify-between gap-2 py-1.5"><span>{i.number} <StatusPill status={i.status} /></span><span className="tabular-nums">{fmtMoney(i.total_minor, i.currency)}</span></li>)}
          </ul>
        )}
      </section>
      <section aria-labelledby="ctr-rel-quote">
        <h3 id="ctr-rel-quote" className="mb-1 font-semibold">Originating quote</h3>
        {detail.quote ? <p>{detail.quote.number} · <StatusPill status={detail.quote.status} /> · {fmtMoney(detail.quote.total_minor, detail.quote.currency)}</p> : <p className="text-muted-foreground">None</p>}
      </section>
      <section aria-labelledby="ctr-rel-children">
        <h3 id="ctr-rel-children" className="mb-1 font-semibold">SOWs and amendments</h3>
        {detail.children.length === 0 ? <p className="text-muted-foreground">None. Set this contract as the parent when creating a SOW.</p> : (
          <ul className="space-y-1">{detail.children.map((ch) => <li key={ch.id}>{ch.number} {ch.title} · <StatusPill status={ch.status} /></li>)}</ul>
        )}
      </section>
    </div>
  );
}

function Activity({ detail, members, me }: { detail: ContractDetail; members: ReturnType<typeof useMembers>["members"]; me: string | null }) {
  if (detail.activity.length === 0) return <p className="text-sm text-muted-foreground">No activity yet.</p>;
  return (
    <ol className="space-y-2 text-sm">
      {detail.activity.map((a) => (
        <li key={a.id} className="flex justify-between gap-3">
          <span>{a.action.replace("contract.", "").replace(/_/g, " ")} <span className="text-xs text-muted-foreground">by {a.actor_id ? memberLabel(members, a.actor_id, me) : "system"}</span></span>
          <span className="shrink-0 text-xs text-muted-foreground">{fmtDate(a.created_at)}</span>
        </li>
      ))}
    </ol>
  );
}
