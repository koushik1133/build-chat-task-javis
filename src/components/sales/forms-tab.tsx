"use client";

import Link from "next/link";
import { useOrigin } from "@/lib/use-origin";
import { useCallback, useEffect, useState } from "react";
import { ClipboardList, Copy, Download, Plus } from "lucide-react";
import { BookDialog, type BookChoice } from "@/components/crm/book-dialog";
import { api } from "@/components/finance/shared";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, Drawer } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { LoadMore } from "@/components/ui/load-more";
import { Pill, StatusPill } from "@/components/ui/pill";
import { answerText, embedSnippet, SUBMISSION_STATUSES } from "@/lib/forms/types.shared";
import type { FormDTO, SubmissionDTO, SubmissionStatus } from "@/lib/forms/types";
import { FormBuilder } from "./form-builder";
import { MissedCallCard } from "./missed-call-card";
import { errorText, type Notice, type SalesMeta } from "./shared";

const TONES = { published: "success", draft: "neutral", archived: "neutral" } as const;
const SUB_TONES = { new: "info", reviewed: "success", spam: "neutral" } as const;

/** Forms with conversion numbers, their answers, sharing, and missed call text back. */
export function FormsTab({ meta, notify, initialForm }: { meta: SalesMeta; notify: (n: Notice) => void; initialForm: string | null }) {
  const [forms, setForms] = useState<FormDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<FormDTO | "new" | null>(null);
  const [answers, setAnswers] = useState<FormDTO | null>(null);
  const [sharing, setSharing] = useState<FormDTO | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setForms((await api<{ forms: FormDTO[] }>("/api/forms")).forms);
    } catch (e) {
      setError(errorText(e, "Could not load forms"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (initialForm && forms) setAnswers((a) => a ?? forms.find((f) => f.id === initialForm) ?? null);
  }, [initialForm, forms]);

  async function remove(f: FormDTO) {
    if (!(await confirmDialog({ title: `Remove "${f.name}"?`, body: "A form with answers is archived so the answers stay readable. One without answers is deleted.", confirmLabel: "Remove", tone: "danger" }))) return;
    try {
      const r = await api<{ outcome: string }>(`/api/forms/${f.id}`, { method: "DELETE" });
      notify({ tone: "success", text: r.outcome === "archived" ? "Form archived." : "Form deleted." });
      void load();
    } catch (e) {
      notify({ tone: "error", text: errorText(e, "Could not remove the form") });
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!forms) return <Loading label="Loading forms…" />;
  return (
    <div className="space-y-6">
      {meta.can.edit && <div className="flex justify-end"><Button touch onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> New form</Button></div>}
      {forms.length === 0 ? (
        <Empty icon={<ClipboardList className="h-5 w-5" aria-hidden />} title="No forms yet" text="Build a form, publish it, and share its link or embed it on your site." />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {forms.map((f) => (
            <li key={f.id} className="flex flex-col rounded-lg border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="min-w-0 truncate font-semibold">{f.name}</h3>
                <StatusPill status={f.status} map={TONES} />
              </div>
              <dl className="mt-3 grid grid-cols-3 gap-2 text-sm">
                <Num label="Views" value={f.stats.views} />
                <Num label="Answers" value={f.stats.submissions} />
                <Num label="Conversion" value={f.stats.conversion_pct === null ? "None yet" : `${f.stats.conversion_pct}%`} />
              </dl>
              <div className="mt-auto flex flex-wrap gap-2 pt-4">
                <Button variant="outline" size="sm" touch onClick={() => setAnswers(f)}>Answers</Button>
                {meta.can.edit && <Button variant="outline" size="sm" touch onClick={() => setEditing(f)}>Edit</Button>}
                <Button variant="outline" size="sm" touch disabled={f.status !== "published"} onClick={() => setSharing(f)}>Share</Button>
                {meta.can.edit && f.status !== "archived" && <Button variant="outline" size="sm" touch onClick={() => void remove(f)}>Remove</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      <MissedCallCard notify={notify} canEdit={meta.can.edit} />
      {editing && <FormBuilder meta={meta} form={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); notify({ tone: "success", text: "Form saved." }); void load(); }} />}
      {answers && <AnswersDrawer form={answers} canEdit={meta.can.edit} onClose={() => setAnswers(null)} />}
      {sharing && <ShareDialog form={sharing} org={meta.org_slug} onClose={() => setSharing(null)} notify={notify} />}
    </div>
  );
}

function Num({ label, value }: { label: string; value: number | string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

function ShareDialog({ form, org, onClose, notify }: { form: FormDTO; org: string; onClose: () => void; notify: (n: Notice) => void }) {
  const origin = useOrigin();
  const link = `${origin}/f/${org}/${form.slug}`;
  const embed = embedSnippet(origin, org, form.slug, form.definition.title);
  async function copy(text: string, what: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify({ tone: "success", text: `${what} copied.` });
    } catch {
      notify({ tone: "error", text: "Could not copy. Select the text and copy it yourself." });
    }
  }
  return (
    <Dialog title={`Share ${form.name}`} description="Add utm_source and similar values to the link to see where answers come from." onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-end gap-2">
          <Field label="Link" className="min-w-0 flex-1"><Input value={link} readOnly dir="ltr" onFocus={(e) => e.target.select()} /></Field>
          <Button variant="outline" touch onClick={() => void copy(link, "Link")} aria-label="Copy link"><Copy className="h-4 w-4" aria-hidden /></Button>
        </div>
        <Field label="Embed code"><Textarea value={embed} readOnly rows={4} dir="ltr" onFocus={(e) => e.target.select()} /></Field>
        <Button variant="outline" touch onClick={() => void copy(embed, "Embed code")}><Copy className="h-4 w-4" aria-hidden /> Copy embed code</Button>
      </div>
    </Dialog>
  );
}

function AnswersDrawer({ form, canEdit, onClose }: { form: FormDTO; canEdit: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<SubmissionDTO[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<SubmissionStatus | "">("");
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = (next: string | null, csv = false) => {
    const p = new URLSearchParams();
    if (status) p.set("status", status);
    if (next) p.set("cursor", next);
    if (csv) p.set("format", "csv");
    return `/api/forms/${form.id}/submissions?${p.toString()}`;
  };
  async function fetchPage(next: string | null) {
    const r = await api<{ submissions: SubmissionDTO[]; next_cursor: string | null }>(url(next));
    setRows((prev) => (next ? [...(prev ?? []), ...r.submissions] : r.submissions));
    setCursor(r.next_cursor);
  }
  const load = async () => {
    setError(null);
    try {
      await fetchPage(null);
    } catch (e) {
      setError(errorText(e, "Could not load answers"));
    }
  };
  useEffect(() => {
    setRows(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only when the form or filter changes
  }, [form.id, status]);

  async function mark(id: string, s: SubmissionStatus) {
    try {
      const r = await api<{ submission: SubmissionDTO }>(`/api/forms/submissions/${id}`, { method: "PATCH", body: JSON.stringify({ status: s }) });
      setRows((x) => (x ?? []).map((v) => (v.id === id ? r.submission : v)));
    } catch (e) {
      setError(errorText(e, "Could not update the answer"));
    }
  }
  const [booking, setBooking] = useState<SubmissionDTO | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ id: string; ok: boolean; text: string; href?: string; linkLabel?: string } | null>(null);
  const [bookError, setBookError] = useState<string | null>(null);

  /** One click from an answer to a customer record, a draft quote or a booking. */
  async function convert(r: SubmissionDTO, to: "customer" | "quote" | "booking", choice?: BookChoice) {
    setBusy(r.id);
    setOutcome(null);
    setBookError(null);
    try {
      const d = await api<{ href: string; contact: { full_name: string }; quote?: { number: string }; submission: SubmissionDTO | null }>(`/api/forms/submissions/${r.id}/convert`, { method: "POST", body: JSON.stringify({ to, ...(choice ? { booking: choice } : {}) }) });
      if (d.submission) setRows((x) => (x ?? []).map((v) => (v.id === r.id ? (d.submission as SubmissionDTO) : v)));
      setBooking(null);
      const text = to === "customer" ? `${d.contact.full_name} is saved as a customer.` : to === "quote" ? `Draft quote ${d.quote?.number ?? ""} made for ${d.contact.full_name}.` : `${d.contact.full_name} is booked in.`;
      setOutcome({ id: r.id, ok: true, text, href: d.href, linkLabel: to === "customer" ? "Open customer" : to === "quote" ? "Open quotes" : "Open calendar" });
    } catch (e) {
      const text = errorText(e, "Could not do that. Try again.");
      if (to === "booking") setBookError(text);
      else setOutcome({ id: r.id, ok: false, text });
    } finally {
      setBusy(null);
    }
  }
  const fields = form.definition.steps.flatMap((s) => s.fields);
  return (
    <Drawer labelledBy="form-answers" onClose={onClose} className="sm:max-w-2xl" header={<h2 id="form-answers" className="truncate text-lg font-semibold">{form.name}: answers</h2>}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Show" className="min-w-[10rem]"><Select value={status} onChange={(e) => setStatus(e.target.value as SubmissionStatus | "")}><option value="">All</option><option value="new">New</option><option value="reviewed">Reviewed</option><option value="spam">Spam</option></Select></Field>
          <a href={url(null, true)} download className="inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9"><Download className="h-4 w-4" aria-hidden /> Download CSV</a>
        </div>
        {error ? (
          <ErrorState message={error} onRetry={() => void load()} />
        ) : !rows ? (
          <Loading label="Loading answers…" />
        ) : rows.length === 0 ? (
          <Empty icon={<ClipboardList className="h-5 w-5" aria-hidden />} title="No answers yet" text="They appear here as soon as someone sends the form." />
        ) : (
          <>
            <ul className="space-y-3">
              {rows.map((r) => (
                <li key={r.id} className="rounded-md border border-border p-3 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium">{r.contact_name ?? r.email ?? "Unknown sender"} {!r.contact_created && r.contact_id && <Pill tone="neutral" title="This address was already a contact. Nothing on the contact was changed.">Known contact</Pill>}</p>
                    <span className="text-xs text-muted-foreground">{new Date(r.created_at).toLocaleString()}</span>
                  </div>
                  <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                    {fields.filter((f) => r.answers[f.key] !== undefined || r.files[f.key]).map((f) => (
                      <div key={f.key} className="min-w-0">
                        <dt className="text-xs text-muted-foreground">{f.label}</dt>
                        <dd className="whitespace-pre-line break-words" dir="auto">
                          {r.files[f.key] ? <a className="underline underline-offset-2" href={`/api/attachments/${r.files[f.key].attachment_id}`} target="_blank" rel="noopener noreferrer">{r.files[f.key].name}</a> : answerText(r.answers[f.key])}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {Object.keys(r.utm).length > 0 && <p className="mt-2 break-words text-xs text-muted-foreground">{Object.entries(r.utm).map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    {canEdit ? <Select aria-label="Status" value={r.status} onChange={(e) => void mark(r.id, e.target.value as SubmissionStatus)} className="w-36">{SUBMISSION_STATUSES.map((s) => <option key={s} value={s}>{s === "new" ? "New" : s === "reviewed" ? "Reviewed" : "Spam"}</option>)}</Select> : <StatusPill status={r.status} map={SUB_TONES} />}
                    {Object.entries(r.result).filter(([, v]) => v.state === "failed").map(([k]) => <Pill key={k} tone="danger">{k} failed</Pill>)}
                  </div>
                  {canEdit && r.status !== "spam" && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button data-creates variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void convert(r, "customer")}>Add as customer</Button>
                      <Button data-creates variant="outline" size="sm" touch disabled={busy !== null} onClick={() => void convert(r, "quote")}>Make a quote</Button>
                      <Button data-creates variant="outline" size="sm" touch disabled={busy !== null} onClick={() => { setBookError(null); setBooking(r); }}>Book them in</Button>
                    </div>
                  )}
                  {outcome?.id === r.id && (
                    <Banner tone={outcome.ok ? "success" : "error"} className="mb-0 mt-2">
                      {outcome.text} {outcome.href && <Link href={outcome.href} className="underline underline-offset-2">{outcome.linkLabel}</Link>}
                    </Banner>
                  )}
                </li>
              ))}
            </ul>
            <LoadMore hasMore={Boolean(cursor)} loading={more} count={rows.length} onMore={async () => { setMore(true); await fetchPage(cursor).catch((e: unknown) => setError(errorText(e, "Could not load more"))); setMore(false); }} noun="answers" />
          </>
        )}
      </div>
      {booking && <BookDialog who={booking.contact_name ?? booking.email ?? "this person"} busy={busy === booking.id} error={bookError} onConfirm={(c) => void convert(booking, "booking", c)} onClose={() => setBooking(null)} />}
    </Drawer>
  );
}
