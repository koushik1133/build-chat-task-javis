"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import { SearchField } from "@/components/ui/search-field";
import { REPLY_BLANKS, SAVED_REPLY_BODY_MAX, SAVED_REPLY_TITLE_MAX, fillSavedReply } from "@/lib/helpdesk/reply-text";
import type { SavedReply } from "@/lib/helpdesk/saved-replies";

/** Pick, add, change and delete the team's saved replies. Picking one hands back the finished text. */

const API = "/api/helpdesk/saved-replies";
const BLANKS = REPLY_BLANKS.map((b) => `{{${b}}}`).join(", ");

type Editing = { id: string | null; title: string; body: string };

async function failure(res: Response, fallback: string): Promise<string> {
  if (res.status === 403) return "You do not have permission to change saved replies.";
  if (res.status === 404) return "That saved reply no longer exists.";
  const d = (await res.json().catch(() => null)) as { detail?: unknown } | null;
  return typeof d?.detail === "string" ? d.detail : fallback;
}

const byTitle = (a: SavedReply, b: SavedReply) => a.title.localeCompare(b.title);

export function SavedRepliesDialog({
  draft,
  customerName,
  ticketNumber,
  onInsert,
  onClose,
}: {
  /** What is typed in the reply box now, offered as the text of a new saved reply. */
  draft: string;
  customerName: string | null;
  ticketNumber: string;
  onInsert: (text: string) => void;
  onClose: () => void;
}) {
  const [replies, setReplies] = useState<SavedReply[] | null>(null);
  const [business, setBusiness] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoadError(false);
    try {
      const res = await fetch(API, { cache: "no-store" });
      if (!res.ok) throw new Error("load_failed");
      const d = await res.json();
      setBusiness(typeof d.business_name === "string" ? d.business_name : null);
      setReplies(d.replies ?? []);
    } catch {
      setLoadError(true);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  function edit(next: Editing | null) {
    setError(null);
    setEditing(next);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!editing || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(editing.id ? `${API}/${editing.id}` : API, {
        method: editing.id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: editing.title.trim(), body: editing.body.trim() }),
      });
      if (!res.ok) {
        setError(await failure(res, "Could not save the reply. Please try again."));
        return;
      }
      const { reply } = (await res.json()) as { reply: SavedReply };
      setReplies((prev) => [...(prev ?? []).filter((r) => r.id !== reply.id), reply].sort(byTitle));
      setQ("");
      setEditing(null);
    } catch {
      setError("Could not save the reply. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(r: SavedReply) {
    const ok = await confirmDialog({ title: `Delete “${r.title}”?`, body: "It is removed for the whole team. Messages already sent stay as they are.", confirmLabel: "Delete", tone: "danger" });
    if (!ok) return;
    setError(null);
    try {
      const res = await fetch(`${API}/${r.id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) {
        setError(await failure(res, "Could not delete the reply. Please try again."));
        return;
      }
      setReplies((prev) => (prev ?? []).filter((x) => x.id !== r.id));
    } catch {
      setError("Could not delete the reply. Please try again.");
    }
  }

  const alert = error && (
    <Banner tone="error" onDismiss={() => setError(null)}>
      {error}
    </Banner>
  );

  if (editing) {
    return (
      <Dialog key="edit" title={editing.id ? "Edit saved reply" : "New saved reply"} onClose={onClose}>
        <form onSubmit={save} className="space-y-3">
          {alert}
          <Field label="Name" required>
            <Input data-autofocus required maxLength={SAVED_REPLY_TITLE_MAX} value={editing.title} onChange={(e) => setEditing({ ...editing, title: e.target.value })} placeholder="Refund times" />
          </Field>
          <Field label="Reply" required hint={`You can use these blanks: ${BLANKS}. They are filled in when you insert the reply.`}>
            <Textarea required rows={8} maxLength={SAVED_REPLY_BODY_MAX} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" touch onClick={() => edit(null)} disabled={busy}>
              Back to list
            </Button>
            <Button type="submit" touch disabled={busy || !editing.title.trim() || !editing.body.trim()}>
              {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Save reply
            </Button>
          </DialogFooter>
        </form>
      </Dialog>
    );
  }

  const needle = q.trim().toLowerCase();
  const shown = (replies ?? []).filter((r) => !needle || r.title.toLowerCase().includes(needle) || r.body.toLowerCase().includes(needle));

  return (
    <Dialog key="list" title="Saved replies" description="Choose one to put it in your reply. You can change it before you send." onClose={onClose}>
      {alert}
      {loadError ? (
        <ErrorState message="Could not load saved replies." onRetry={() => void load()} />
      ) : replies === null ? (
        <Loading label="Loading saved replies…" className="py-8" />
      ) : (
        <div className="space-y-3">
          {replies.length > 0 && <SearchField value={q} onChange={setQ} label="Search saved replies" />}
          {shown.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">{replies.length ? "No saved replies match." : "No saved replies yet. Add the answers you type most often."}</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {shown.map((r) => (
                <li key={r.id} className="flex items-center gap-1 p-1">
                  <button
                    type="button"
                    onClick={() => onInsert(fillSavedReply(r.body, { customer_name: customerName, ticket_number: ticketNumber, business_name: business }))}
                    className="min-h-11 min-w-0 flex-1 rounded-md px-2 py-1.5 text-start hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="block truncate text-sm font-medium">{r.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{r.body}</span>
                  </button>
                  <Button type="button" variant="ghost" size="icon-sm" touch aria-label={`Edit ${r.title}`} onClick={() => edit({ id: r.id, title: r.title, body: r.body })}>
                    <Pencil className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                  <Button type="button" variant="ghost" size="icon-sm" touch aria-label={`Delete ${r.title}`} onClick={() => void remove(r)}>
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" touch onClick={() => edit({ id: null, title: "", body: "" })}>
              <Plus className="h-3.5 w-3.5" aria-hidden /> New saved reply
            </Button>
            {draft.trim() && (
              <Button type="button" variant="outline" size="sm" touch onClick={() => edit({ id: null, title: "", body: draft.trim().slice(0, SAVED_REPLY_BODY_MAX) })}>
                Save what I typed as a reply
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
