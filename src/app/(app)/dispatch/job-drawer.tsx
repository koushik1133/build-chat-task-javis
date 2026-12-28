"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Camera, CheckCircle2, Circle, FileText, Loader2, Receipt, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Drawer } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { StatusPill, type Tone } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import { CustomerPicker, type JobCustomer } from "@/components/jobs/customer-picker";
import type { JobDTO, JobEventRow } from "@/lib/scheduling/jobs";
import type { AttachmentDTO } from "@/lib/attachments/types";

const STATUS_TONE: Record<string, Tone> = { unscheduled: "neutral", scheduled: "info", en_route: "accent", on_site: "warning", completed: "success", cancelled: "neutral", invoiced: "violet" };
const NEXT: Record<string, Array<{ to: string; label: string }>> = {
  unscheduled: [{ to: "cancelled", label: "Cancel job" }],
  scheduled: [
    { to: "en_route", label: "En route" },
    { to: "on_site", label: "On site" },
    { to: "cancelled", label: "Cancel" },
  ],
  en_route: [{ to: "on_site", label: "Arrived" }],
  on_site: [{ to: "completed", label: "Complete" }],
  completed: [],
  cancelled: [{ to: "unscheduled", label: "Reopen" }],
  invoiced: [],
};

interface Detail {
  job: JobDTO;
  events: JobEventRow[];
  photos: AttachmentDTO[];
  contact: JobCustomer | null;
}

interface CompletionInfo {
  warnings: string[];
  invoice: { number: string } | null;
  invoiceNotes?: string[];
}

type NoticeState = { tone: "success" | "error" | "warn"; text: string };

/** One plain-words message for the end of a job: what happened to the invoice and anything left off it. */
function completionNotice(c: CompletionInfo | null): NoticeState {
  const base = "Job completed: parts consumed, labour logged, report filed.";
  if (!c) return { tone: "success", text: base };
  const notes = [...(c.invoiceNotes ?? []), ...c.warnings];
  if (c.invoice) return { tone: notes.length ? "warn" : "success", text: [`${base} Invoice ${c.invoice.number} raised.`, ...notes].join(" ") };
  return { tone: "warn", text: [base, ...(notes.length ? notes : ["No invoice was raised."])].join(" ") };
}

interface Product {
  id: string;
  name: string;
}

export function JobDrawer({ jobId, timezone, onClose, onChanged }: { jobId: string; /** The board's time zone, so both show the same clock. */ timezone?: string; onClose: () => void; onChanged: () => void }) {
  const headingId = useId();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [changingCustomer, setChangingCustomer] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [partId, setPartId] = useState("");
  const [partQty, setPartQty] = useState("1");

  const load = useCallback(async () => {
    setError(null);
    try {
      setD(await api<Detail>(`/api/jobs/${jobId}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the job");
    }
  }, [jobId]);
  useEffect(() => {
    void load();
    api<{ products: Product[] }>("/api/products")
      .then((r) => setProducts(r.products))
      .catch(() => setProducts([]));
  }, [load]);

  async function run(key: string, fn: () => Promise<unknown>, ok?: string) {
    setBusy(key);
    setNotice(null);
    try {
      await fn();
      if (ok) setNotice({ tone: "success", text: ok });
      await load();
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "That didn't work" });
    } finally {
      setBusy(null);
    }
  }

  const job = d?.job;
  const productName = (id: string) => products.find((p) => p.id === id)?.name ?? id.slice(0, 8);

  async function setStatus(to: string) {
    if (!job) return;
    await run(`status:${to}`, async () => {
      const r = await api<{ completion: CompletionInfo | null }>(`/api/jobs/${job.id}/status`, { method: "POST", body: JSON.stringify({ status: to }) });
      if (to === "completed") setNotice(completionNotice(r.completion));
    });
  }

  /** Generate (or, after the earlier one was voided, regenerate) the invoice and say exactly what it was built from. */
  async function raiseInvoice() {
    if (!job) return;
    await run("invoice", async () => {
      const res = await fetch(`/api/jobs/${job.id}/invoice`, { method: "POST", headers: { "Content-Type": "application/json" } });
      const data = (await res.json().catch(() => ({}))) as { invoice?: { number: string }; notes?: string[]; detail?: string; error?: string };
      if (res.status === 422) {
        setNotice({ tone: "warn", text: [data.detail ?? "There is nothing to bill on this job.", ...(data.notes ?? [])].join(" ") });
        return;
      }
      if (!res.ok) throw new Error(data.detail ?? `Request failed (${res.status})`);
      const notes = data.notes ?? [];
      setNotice({ tone: notes.length ? "warn" : "success", text: [`Invoice ${data.invoice?.number ?? ""} raised.`.replace("  ", " "), ...notes].join(" ") });
    });
  }

  async function setCustomer(c: JobCustomer | null) {
    if (!job) return;
    setChangingCustomer(false);
    await run("customer", () => api(`/api/jobs/${job.id}`, { method: "PATCH", body: JSON.stringify({ contact_id: c?.id ?? null }) }), c ? `Customer set to ${c.full_name}.` : "Customer removed.");
  }

  async function savePart(parts: Array<{ product_id: string; qty: number }>) {
    if (!job) return;
    await run("parts", () => api(`/api/jobs/${job.id}/parts`, { method: "PUT", body: JSON.stringify({ parts }) }));
  }

  async function upload(file: File, itemId: string | null) {
    if (!job) return;
    await run(`photo:${itemId ?? "job"}`, async () => {
      const fd = new FormData();
      fd.append("file", file);
      if (itemId) fd.append("item_id", itemId);
      const res = await fetch(`/api/jobs/${job.id}/photos`, { method: "POST", body: fd });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { detail?: string }).detail ?? "Upload failed");
    }, "Photo added.");
  }

  const locked = !job || job.status === "invoiced" || job.status === "cancelled";

  return (
    <Drawer
      labelledBy={headingId}
      onClose={onClose}
      header={
        <div className="min-w-0">
          <h2 id={headingId} className="truncate text-base font-semibold">
            {job ? `${job.number} · ${job.title}` : "Job"}
          </h2>
          {job && <StatusPill status={job.status} map={STATUS_TONE} label={job.status.replace("_", " ")} />}
        </div>
      }
      footer={
        job ? (
          <div className="flex flex-wrap gap-2">
            {(NEXT[job.status] ?? []).map((n) => (
              <Button key={n.to} size="sm" touch variant={n.to === "cancelled" ? "outline" : "default"} disabled={busy !== null} onClick={() => void setStatus(n.to)}>
                {busy === `status:${n.to}` && <Loader2 className="mr-1 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
                {n.to === "invoiced" && <Receipt className="mr-1 h-4 w-4" aria-hidden />}
                {n.label}
              </Button>
            ))}
            {(job.status === "completed" || (job.status === "invoiced" && !job.invoice_id)) && (
              <Button size="sm" touch disabled={busy !== null} onClick={() => void raiseInvoice()}>
                {busy === "invoice" ? <Loader2 className="mr-1 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Receipt className="mr-1 h-4 w-4" aria-hidden />}
                {job.status === "invoiced" ? "Regenerate invoice" : "Generate invoice"}
              </Button>
            )}
            <Button asChild variant="outline" size="sm" touch>
              <a href={`/api/jobs/${job.id}/report`} target="_blank" rel="noopener noreferrer">
                <FileText className="mr-1 h-4 w-4" aria-hidden />
                Report PDF
              </a>
            </Button>
          </div>
        ) : null
      }
    >
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !job || !d ? (
        <Loading label="Loading job…" />
      ) : (
        <div className="space-y-5 text-sm">
          {notice && (
            <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
              {notice.text}
            </Banner>
          )}
          <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1 [&>dd]:[overflow-wrap:anywhere]">
            <dt className="text-muted-foreground">Customer</dt>
            <dd>
              {changingCustomer ? (
                <div className="space-y-2">
                  <CustomerPicker value={null} onChange={(c) => void setCustomer(c)} />
                  <Button type="button" variant="ghost" size="sm" touch onClick={() => setChangingCustomer(false)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <span className="flex flex-wrap items-center gap-x-2">
                  {d.contact ? (
                    <span>
                      <bdi className="font-medium">{d.contact.full_name}</bdi>
                      {d.contact.phone && <> · <a className="underline" href={`tel:${d.contact.phone}`}><bdi>{d.contact.phone}</bdi></a></>}
                      {d.contact.email && <> · <a className="underline" href={`mailto:${d.contact.email}`}><bdi>{d.contact.email}</bdi></a></>}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">No customer yet: no on-the-way text, completion email or named invoice.</span>
                  )}
                  {!locked && (
                    <Button type="button" variant="outline" size="sm" touch disabled={busy !== null} onClick={() => setChangingCustomer(true)}>
                      {d.contact ? "Change" : "Add customer"}
                    </Button>
                  )}
                </span>
              )}
            </dd>
            <dt className="text-muted-foreground">Site</dt>
            <dd>{job.address_text || "—"}</dd>
            <dt className="text-muted-foreground">Scheduled</dt>
            <dd>{job.scheduled_start ? `${new Date(job.scheduled_start).toLocaleString([], { dateStyle: "medium", timeStyle: "short", timeZone: timezone })}${job.scheduled_end ? ` – ${new Date(job.scheduled_end).toLocaleTimeString([], { timeStyle: "short", timeZone: timezone })}` : ""}${timezone ? ` (${timezone})` : ""}` : "Not scheduled"}</dd>
            <dt className="text-muted-foreground">Priority</dt>
            <dd className="capitalize">{job.priority}</dd>
            <dt className="text-muted-foreground">Labour</dt>
            <dd>{job.labour_minutes ? `${job.labour_minutes} min` : "—"}</dd>
            {job.invoice_id && (
              <>
                <dt className="text-muted-foreground">Invoice</dt>
                <dd>
                  <a className="underline" href={`/billing?invoice=${job.invoice_id}`}>
                    {job.invoice_number ? `Open invoice ${job.invoice_number}` : "Open invoice"}
                  </a>
                  {job.invoice_status && <span className="ml-2 text-xs capitalize text-muted-foreground">{job.invoice_status.replace("_", " ")}</span>}
                </dd>
              </>
            )}
            {job.status === "invoiced" && !job.invoice_id && (
              <>
                <dt className="text-muted-foreground">Invoice</dt>
                <dd className="text-amber-700 dark:text-amber-300">{job.voided_invoice_number ? `Invoice ${job.voided_invoice_number} was voided.` : "The invoice is gone."} Use Regenerate invoice to raise a new one.</dd>
              </>
            )}
          </dl>
          {job.description && <p className="whitespace-pre-wrap text-muted-foreground">{job.description}</p>}

          <section aria-labelledby={`${headingId}-cl`}>
            <h3 id={`${headingId}-cl`} className="mb-2 font-semibold">
              Checklist
            </h3>
            {job.checklist.length === 0 ? (
              <p className="text-muted-foreground">No checklist on this job.</p>
            ) : (
              <ul className="space-y-2">
                {job.checklist.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
                    <button
                      type="button"
                      disabled={locked || busy !== null}
                      aria-pressed={item.done}
                      onClick={() => void run(`cl:${item.id}`, () => api(`/api/jobs/${job.id}/checklist`, { method: "PATCH", body: JSON.stringify({ item_id: item.id, done: !item.done }) }))}
                      className="flex min-h-11 flex-1 items-center gap-2 text-left sm:min-h-0"
                    >
                      {item.done ? <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-hidden /> : <Circle className="h-4 w-4 text-muted-foreground" aria-hidden />}
                      <span className={item.done ? "line-through" : ""}>
                        {item.label}
                        {item.required && <span className="ml-1 text-xs text-destructive">required</span>}
                      </span>
                    </button>
                    {item.photo_ids.length > 0 && <span className="text-xs text-muted-foreground">{item.photo_ids.length} photo{item.photo_ids.length === 1 ? "" : "s"}</span>}
                    {!locked && (
                      <label className="inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-md px-2 text-xs hover:bg-secondary/60 sm:min-h-0">
                        <Camera className="h-4 w-4" aria-hidden />
                        <span className="sr-only">Add photo for {item.label}</span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void upload(f, item.id);
                            e.target.value = "";
                          }}
                        />
                      </label>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby={`${headingId}-parts`}>
            <h3 id={`${headingId}-parts`} className="mb-2 font-semibold">
              Parts
            </h3>
            {job.parts.length === 0 ? (
              <p className="text-muted-foreground">No parts recorded.</p>
            ) : (
              <ul className="mb-2 space-y-1">
                {job.parts.map((p) => (
                  <li key={p.product_id} className="flex items-center justify-between gap-2">
                    <span>
                      {productName(p.product_id)} × {p.qty}
                    </span>
                    {!locked && job.status !== "completed" && (
                      <Button variant="ghost" size="icon-sm" touch aria-label={`Remove ${productName(p.product_id)}`} onClick={() => void savePart(job.parts.filter((x) => x.product_id !== p.product_id))}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!locked && job.status !== "completed" && products.length > 0 && (
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Product" className="min-w-40 flex-1">
                  <Select value={partId} onChange={(e) => setPartId(e.target.value)}>
                    <option value="">Choose…</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Qty" className="w-20">
                  <Input type="number" min={1} max={10000} value={partQty} onChange={(e) => setPartQty(e.target.value)} />
                </Field>
                <Button data-creates
                  size="sm"
                  touch
                  disabled={!partId || busy !== null}
                  onClick={() => {
                    const qty = Math.max(1, Math.floor(Number(partQty) || 1));
                    const rest = job.parts.filter((x) => x.product_id !== partId);
                    void savePart([...rest, { product_id: partId, qty }]);
                    setPartId("");
                    setPartQty("1");
                  }}
                >
                  Add part
                </Button>
              </div>
            )}
          </section>

          <section aria-labelledby={`${headingId}-photos`}>
            <h3 id={`${headingId}-photos`} className="mb-2 font-semibold">
              Photos & files
            </h3>
            {d.photos.length === 0 ? <p className="text-muted-foreground">None yet.</p> : (
              <ul className="space-y-1">
                {d.photos.map((p) => (
                  <li key={p.id}>
                    <a className="underline" href={`/api/attachments/${p.id}`} target="_blank" rel="noopener noreferrer">
                      {p.file_name}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby={`${headingId}-sig`}>
            <h3 id={`${headingId}-sig`} className="mb-2 font-semibold">
              Customer signature
            </h3>
            {job.customer_signature ? (
              <div>
                {job.customer_signature.svg_path ? (
                  <svg viewBox="0 0 400 150" className="h-24 w-full max-w-sm rounded border border-border bg-white" role="img" aria-label={`Signature of ${job.customer_signature.name}`}>
                    <path d={job.customer_signature.svg_path} fill="none" stroke="#111" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                ) : null}
                <p className="mt-1 text-xs text-muted-foreground">
                  {job.customer_signature.name}
                  {job.customer_signature.typed ? " (typed confirmation)" : ""} · {new Date(job.customer_signature.signed_at).toLocaleString()}
                </p>
              </div>
            ) : (
              <p className="text-muted-foreground">Not signed yet. The technician captures it on the crew link.</p>
            )}
          </section>

          <section aria-labelledby={`${headingId}-tl`}>
            <h3 id={`${headingId}-tl`} className="mb-2 font-semibold">
              Timeline
            </h3>
            <ol className="space-y-1 border-l border-border pl-3">
              {d.events.map((e) => (
                <li key={e.id} className="text-xs">
                  <span className="text-muted-foreground">{new Date(e.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short", timeZone: timezone })}</span> · <span className="font-medium">{(e.kind.charAt(0).toUpperCase() + e.kind.slice(1)).replace(/_/g, " ")}</span>
                  {e.note ? ` · ${e.note}` : ""}
                </li>
              ))}
            </ol>
          </section>
        </div>
      )}
    </Drawer>
  );
}
