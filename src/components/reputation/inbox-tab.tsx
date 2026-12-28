"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Archive, Check, Loader2, MessageSquareReply, Plus, Sparkles, Star, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { useDebouncedValue } from "@/components/ui/hooks";
import { api } from "@/components/finance/shared";
import { fmtDate } from "@/lib/money/format";
import type { ReviewDTO } from "@/lib/reputation/reviews";
import { RatingStars, errText, type Notice } from "./shared";

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

/** Unified review inbox. Replies are drafted here and only published when a person approves them. */
export function InboxTab({ onNotice, onChanged }: { onNotice: (n: Notice) => void; onChanged: () => void }) {
  const [reviews, setReviews] = useState<ReviewDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rating, setRating] = useState("");
  const [view, setView] = useState("unreplied");
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 300);
  const [reply, setReply] = useState<ReviewDTO | null>(null);
  const [dialog, setDialog] = useState<null | "add" | "import">(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const sp = new URLSearchParams();
    if (rating) sp.set("rating", rating);
    if (view === "unreplied") sp.set("unreplied", "1");
    else if (view !== "all") sp.set("state", view);
    if (dq.trim()) sp.set("q", dq.trim());
    try {
      const list = (await api<{ reviews: ReviewDTO[] }>(`/api/reputation/reviews?${sp.toString()}`)).reviews;
      setReviews(view === "unreplied" ? list.filter((r) => r.state !== "archived") : list);
    } catch (e) {
      setError(errText(e, "Could not load reviews."));
    }
  }, [rating, view, dq]);
  useEffect(() => { void load(); }, [load]);

  async function patch(r: ReviewDTO, body: Record<string, unknown>, text: string) {
    setBusy(r.id);
    try {
      await api(`/api/reputation/reviews/${r.id}`, { method: "PATCH", body: JSON.stringify(body) });
      onNotice({ tone: "success", text });
      await load();
      onChanged();
    } catch (e) {
      onNotice({ tone: "error", text: errText(e, "Could not save.") });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <div className="mb-3 grid gap-2 sm:flex sm:flex-wrap sm:items-center">
        <Input className="sm:w-56" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search reviews" aria-label="Search reviews" />
        <Select className="sm:w-44" value={view} onChange={(e) => setView(e.target.value)} aria-label="Show">
          <option value="unreplied">Not answered</option>
          <option value="all">All reviews</option>
          <option value="new">New</option>
          <option value="seen">Seen</option>
          <option value="archived">Archived</option>
        </Select>
        <Select className="sm:w-36" value={rating} onChange={(e) => setRating(e.target.value)} aria-label="Rating">
          <option value="">Any rating</option>
          {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} of 5</option>)}
        </Select>
        <div className="flex flex-wrap gap-2 sm:ms-auto">
          <Button data-creates variant="outline" touch onClick={() => setDialog("import")}><Upload className="h-4 w-4" aria-hidden /> Import file</Button>
          <Button touch onClick={() => setDialog("add")}><Plus className="h-4 w-4" aria-hidden /> Add review</Button>
        </div>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !reviews ? (
        <Loading label="Loading reviews…" className="rounded-xl border border-border bg-card" />
      ) : reviews.length === 0 ? (
        dq.trim() || rating ? (
          <Empty icon={<Star className="h-5 w-5" />} title="No matching reviews" action={<Button variant="outline" touch onClick={() => { setQ(""); setRating(""); }}>Clear search and rating</Button>} />
        ) : view === "unreplied" ? (
          <Empty icon={<Star className="h-5 w-5" />} title="No reviews waiting for a reply" text="New reviews appear here. To see older ones choose All reviews. To bring some in, connect a site under Sources or add one by hand." />
        ) : (
          <Empty icon={<Star className="h-5 w-5" />} title="No reviews here" text="Connect a site under Sources, import a file or add a review by hand." />
        )
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card" aria-label="Reviews">
          {reviews.map((r) => (
            <li key={r.id} className="px-4 py-4" aria-busy={busy === r.id || undefined}>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <RatingStars rating={r.rating} />
                <bdi className="font-medium">{r.author_name}</bdi>
                <span className="text-muted-foreground">{fmtDate(r.reviewed_at)} · {r.source_name ?? r.source_kind}</span>
                {r.state === "new" && <Pill tone="info">New</Pill>}
                {r.reply_status === "posted" && <Pill tone="success">Answered</Pill>}
                {r.reply_status === "draft" && <Pill tone="warning">Draft</Pill>}
                {r.reply_status === "failed" && <Pill tone="danger">Reply failed</Pill>}
                {r.ticket_id && <Link className="text-xs underline underline-offset-2" href={`/helpdesk?ticket=${r.ticket_id}`}>Ticket</Link>}
              </div>
              {r.body && <p dir="auto" className="mt-2 whitespace-pre-line text-sm [overflow-wrap:anywhere]">{r.body}</p>}
              {r.reply_status === "posted" && r.reply_text && <p dir="auto" className="mt-2 border-s-2 border-border ps-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">{r.reply_text}</p>}
              {r.reply_error && <p className="mt-2 text-sm text-destructive">{r.reply_error}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {r.reply_status !== "posted" && r.reply_status !== "posting" && <Button size="sm" variant="outline" touch onClick={() => setReply(r)}><MessageSquareReply className="h-3.5 w-3.5" aria-hidden /> Reply</Button>}
                {r.state === "new" && <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void patch(r, { state: "seen" }, "Marked as seen.")}><Check className="h-3.5 w-3.5" aria-hidden /> Seen</Button>}
                <Button size="sm" variant="ghost" touch disabled={busy !== null} aria-pressed={r.show_on_wall} onClick={() => void patch(r, { show_on_wall: !r.show_on_wall }, r.show_on_wall ? "Removed from the review wall." : "Shown on the review wall.")}>{r.show_on_wall ? "On the wall" : "Show on wall"}</Button>
                <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => void patch(r, { state: r.state === "archived" ? "seen" : "archived" }, r.state === "archived" ? "Restored." : "Archived.")}><Archive className="h-3.5 w-3.5" aria-hidden /> {r.state === "archived" ? "Restore" : "Archive"}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {reply && <ReplyDialog review={reply} onClose={() => setReply(null)} onDone={(m) => { setReply(null); onNotice({ tone: "success", text: m }); void load(); onChanged(); }} />}
      {dialog === "add" && <AddDialog onClose={() => setDialog(null)} onDone={(m) => { setDialog(null); onNotice({ tone: "success", text: m }); void load(); onChanged(); }} />}
      {dialog === "import" && <ImportDialog onClose={() => setDialog(null)} onDone={(m) => { setDialog(null); onNotice({ tone: "success", text: m }); void load(); onChanged(); }} />}
    </div>
  );
}

function ReplyDialog({ review, onClose, onDone }: { review: ReviewDTO; onClose: () => void; onDone: (m: string) => void }) {
  const [text, setText] = useState(review.reply_draft ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ai, setAi] = useState(review.reply_by_ai);
  async function run(action: "draft" | "save" | "approve") {
    setBusy(action);
    setError(null);
    try {
      const r = await api<{ review: ReviewDTO }>(`/api/reputation/reviews/${review.id}`, { method: "POST", body: JSON.stringify({ action, ...(action === "draft" ? {} : { text }) }) });
      if (action === "draft") {
        setText(r.review.reply_draft ?? "");
        setAi(r.review.reply_by_ai);
      } else onDone(action === "approve" ? "Reply approved." : "Draft saved.");
    } catch (e) {
      setError(errText(e, "Could not save the reply."));
    } finally {
      setBusy(null);
    }
  }
  const posts = review.source_kind === "google";
  return (
    <Dialog title={`Reply to ${review.author_name}`} onClose={onClose}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      <div className="space-y-3">
        <div className="rounded-lg border border-border p-3 text-sm"><RatingStars rating={review.rating} />{review.body && <p dir="auto" className="mt-1 whitespace-pre-line [overflow-wrap:anywhere]">{review.body}</p>}</div>
        <Field label="Your reply" hint={posts ? "Approving posts exactly this text publicly." : "This source cannot receive replies. Approving records what you answered."}>
          <Textarea rows={6} maxLength={2000} value={text} onChange={(e) => { setText(e.target.value); setAi(false); }} dir="auto" />
        </Field>
        {ai && <p className="text-xs text-muted-foreground">Drafted by AI. Read it before you approve it.</p>}
        <DialogFooter start={<Button variant="outline" touch disabled={busy !== null} onClick={() => void run("draft")}>{busy === "draft" ? spinner : <Sparkles className="h-4 w-4" aria-hidden />} Draft a reply</Button>}>
          <Button variant="outline" touch disabled={busy !== null} onClick={() => void run("save")}>Save draft</Button>
          <Button touch disabled={busy !== null || text.trim().length < 2} onClick={() => void run("approve")}>{busy === "approve" && spinner} {posts ? "Approve and post" : "Approve"}</Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}

function AddDialog({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void }) {
  const [f, setF] = useState({ author: "", rating: "5", body: "", date: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      await api("/api/reputation/reviews", { method: "POST", body: JSON.stringify({ author: f.author.trim(), rating: Number(f.rating), body: f.body.trim() || null, ...(f.date ? { reviewed_at: new Date(`${f.date}T12:00:00Z`).toISOString() } : {}) }) });
      onDone("Review added.");
    } catch (e) {
      setError(errText(e, "Could not add the review."));
      setBusy(false);
    }
  }
  return (
    <Dialog title="Add a review" onClose={onClose}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      <div className="space-y-3">
        <Field label="Customer" required><Input value={f.author} maxLength={120} onChange={(e) => setF({ ...f, author: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Rating"><Select value={f.rating} onChange={(e) => setF({ ...f, rating: e.target.value })}>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} of 5</option>)}</Select></Field>
          <Field label="Date"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        </div>
        <Field label="Review"><Textarea rows={4} maxLength={5000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
        <DialogFooter>
          <Button variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button touch disabled={busy || !f.author.trim()} onClick={() => void go()}>{busy && spinner} Add</Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}

interface ImportResult { total: number; created: number; duplicates: number; errors: Array<{ row: number; error: string }> }
function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void }) {
  const [csv, setCsv] = useState("");
  const [check, setCheck] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go(dry: boolean) {
    setBusy(true);
    setError(null);
    try {
      const { result } = await api<{ result: ImportResult }>("/api/reputation/import", { method: "POST", body: JSON.stringify({ csv, dry_run: dry }) });
      if (dry) setCheck(result);
      else onDone(`${result.created} added, ${result.duplicates} already there.`);
    } catch (e) {
      setError(errText(e, "Could not import."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Import reviews" onClose={onClose}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      <div className="space-y-3">
        <Field label="CSV file" hint="Columns: rating, author, text, date. Importing the same file twice adds nothing.">
          <Input type="file" accept=".csv,text/csv" onChange={(e) => { const file = e.target.files?.[0]; setCheck(null); if (file) void file.text().then(setCsv); }} />
        </Field>
        {check && (
          <div className="text-sm" role="status">
            <p>{check.total - check.errors.length} of {check.total} rows can be imported.</p>
            {check.errors.length > 0 && <ul className="mt-1 list-disc ps-5 text-muted-foreground">{check.errors.slice(0, 5).map((e) => <li key={`${e.row}-${e.error}`}>Row {e.row}: {e.error}</li>)}</ul>}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" touch disabled={busy || !csv} onClick={() => void go(true)}>Check</Button>
          <Button touch disabled={busy || !check || check.total === 0} onClick={() => void go(false)}>{busy && spinner} Import</Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}
