"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, ErrorState } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import type { TestimonialDTO } from "@/lib/engagement/reviews";
import { apiJson, errMsg } from "./shared";

const save = (id: string, json: { quote?: string; published?: boolean }) => apiJson(`/api/engagement/testimonials/${encodeURIComponent(id)}`, { method: "PATCH", json });

function EditDialog({ item, onClose, onSaved }: { item: TestimonialDTO; onClose: () => void; onSaved: () => void }) {
  const [quote, setQuote] = useState(item.quote);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setErr(null);
    try { await save(item.id, { quote: quote.trim() }); onSaved(); } catch (e2) { setErr(errMsg(e2)); setBusy(false); }
  }
  return (
    <Dialog title="Edit testimonial" description={`From ${item.author_name}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {err && <Banner tone="error">{err}</Banner>}
        <Field label="Quote" hint="Shorten it or fix a typo. Keep the customer's own meaning." required><Textarea rows={5} value={quote} onChange={(e) => setQuote(e.target.value)} maxLength={1000} required /></Field>
        <DialogFooter><Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button><Button type="submit" touch disabled={busy || !quote.trim()}>{busy ? "Saving…" : "Save"}</Button></DialogFooter>
      </form>
    </Dialog>
  );
}

/** Whether a testimonial is on the public reviews page, with Edit and Unpublish (or Publish) next to it. */
export function TestimonialActions({ id, testimonials, onChanged }: { id: string; testimonials: TestimonialDTO[]; onChanged: () => void }) {
  const item = testimonials.find((x) => x.id === id);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const working = useRef(false);
  // An older one that is not in the loaded list: still show what it is.
  if (!item) return <Pill tone="neutral">Testimonial</Pill>;
  async function setPublished(published: boolean) {
    if (working.current) return;
    working.current = true;
    try {
      if (!published && !(await confirmDialog({ title: "Unpublish this testimonial?", body: "It comes off your public reviews page and website. You can publish it again later.", confirmLabel: "Unpublish" }))) return;
      setBusy(true); setErr(null);
      await save(id, { published });
      onChanged();
    } catch (e) { setErr(errMsg(e)); } finally { working.current = false; setBusy(false); }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Pill tone={item.published ? "success" : "neutral"}>{item.published ? "Published testimonial" : "Not published"}</Pill>
      <Button size="sm" variant="ghost" touch disabled={busy} onClick={() => setEditing(true)}>Edit</Button>
      <Button size="sm" variant="outline" touch disabled={busy} onClick={() => void setPublished(!item.published)}>{item.published ? "Unpublish" : "Publish"}</Button>
      {err && <p role="alert" className="basis-full text-xs text-destructive">{err}</p>}
      {editing && <EditDialog item={item} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); onChanged(); }} />}
    </div>
  );
}

/** Every testimonial, including ones whose survey answer is too old to be in the results above. */
export function TestimonialList({ items, error, onRetry, onChanged }: { items: TestimonialDTO[]; error: string | null; onRetry: () => void; onChanged: () => void }) {
  if (error) return <ErrorState message={error} onRetry={onRetry} />;
  if (items.length === 0) return null;
  return (
    <section aria-labelledby="testimonials-h">
      <h3 id="testimonials-h" className="mb-1 text-sm font-semibold">Your testimonials</h3>
      <ul className="divide-y divide-border rounded-lg border border-border">
        {items.map((x) => (
          <li key={x.id} className="flex flex-wrap items-start justify-between gap-2 p-3 text-sm">
            <div className="min-w-0">
              <p className="[overflow-wrap:anywhere]">{x.quote}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{x.author_name}</p>
            </div>
            <TestimonialActions id={x.id} testimonials={items} onChanged={onChanged} />
          </li>
        ))}
      </ul>
    </section>
  );
}
