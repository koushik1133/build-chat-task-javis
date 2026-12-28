"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { api } from "@/components/finance/shared";
import type { ApplicationDTO, PostingDTO } from "@/lib/recruiting/types";

/** Staff adds a sourced / referred candidate to a posting (deduped by email; no consent record is created). */
export function AddCandidateDialog({ posting, onClose, onAdded }: { posting: PostingDTO; onClose: () => void; onAdded: (applicationId: string) => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [link, setLink] = useState("");
  const [source, setSource] = useState("manual");
  const [notes, setNotes] = useState("");
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ application: ApplicationDTO }>("/api/recruiting/applications", {
        method: "POST",
        body: JSON.stringify({ posting_id: posting.id, full_name: name.trim(), email: email.trim(), phone: phone.trim() || null, links: link.trim() ? [link.trim()] : [], cover_letter: notes.trim() || null, source, notify }),
      });
      onAdded(r.application.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the candidate");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="Add candidate" description={`Add someone to ${posting.title}. Attach a CV from the candidate drawer.`} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={160} autoComplete="off" /></Field>
          <Field label="Email" required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} autoComplete="off" /></Field>
          <Field label="Phone"><Input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} /></Field>
          <Field label="Profile link"><Input type="url" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" /></Field>
          <Field label="Source">
            <Select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="manual">Sourced</option>
              <option value="referral">Referral</option>
            </Select>
          </Field>
        </div>
        <Field label="Notes / cover letter"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} maxLength={10_000} /></Field>
        <Checkbox label="Email the candidate that their application was received" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !name.trim() || !email.trim()}>{busy ? "Adding…" : "Add candidate"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
