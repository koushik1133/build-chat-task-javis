"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { confirmDialog } from "@/components/ui/confirm-dialog";

/** Hand a ticket to someone else: the new holder gets a fresh code + link by email, this QR stops working. */
export function TransferForm({ token, ticketId, label }: { token: string; ticketId: string; label: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "error" | "success"; text: string } | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const ok = await confirmDialog({ title: "Transfer this ticket?", body: `${name.trim()} (${email.trim()}) will get a new ticket by email. Your QR code for this seat stops working immediately.`, confirmLabel: "Transfer", tone: "danger" });
    if (!ok) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`/api/ticketing/t/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket_id: ticketId, name: name.trim(), email: email.trim() }) });
      const data = (await res.json().catch(() => null)) as { detail?: string } | null;
      if (!res.ok) throw new Error(data?.detail ?? "Transfer failed");
      setMsg({ tone: "success", text: `Sent to ${email.trim()}.` });
      setOpen(false);
      router.refresh();
    } catch (err) {
      setMsg({ tone: "error", text: err instanceof Error ? err.message : "Transfer failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 w-full text-start">
      {msg && <Banner tone={msg.tone}>{msg.text}</Banner>}
      {open ? (
        <form onSubmit={submit} className="space-y-2" aria-label={`Transfer ${label}`}>
          <Field label="New holder's name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} /></Field>
          <Field label="New holder's email" required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" touch onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" touch disabled={busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />} Transfer</Button>
          </div>
        </form>
      ) : (
        <Button type="button" variant="outline" size="sm" touch className="w-full" onClick={() => setOpen(true)} aria-label={`Transfer ${label}`}>Transfer to someone else</Button>
      )}
    </div>
  );
}
