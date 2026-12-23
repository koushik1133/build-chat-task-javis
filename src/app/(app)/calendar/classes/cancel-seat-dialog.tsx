"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/input";
import { Banner } from "@/components/ui/feedback";

/**
 * Cancelling a seat. Before the class starts the session credit simply goes back. After it started the credit is
 * kept unless a reason is written, which is the record that staff chose to give it back.
 */
export function CancelSeatDialog({ name, started, hasCredit, paid = null, onClose, onConfirm }: { name: string; started: boolean; hasCredit: boolean; /** What was paid online for this place. */ paid?: string | null; onClose: () => void; onConfirm: (reason: string | null) => Promise<void> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onConfirm(reason.trim() || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel the seat");
      setBusy(false);
    }
  }

  return (
    <Dialog title={`Cancel ${name}'s seat`} onClose={onClose} size="sm">
      <form onSubmit={(e) => void submit(e)} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        {started ? (
          <Banner tone="warn">
            This class has already started. {hasCredit ? "The session credit is not given back unless you write a reason below." : paid ? `The ${paid} paid online is not returned unless you write a reason below.` : "The seat is removed from the roster."}
          </Banner>
        ) : (
          <p className="text-sm text-muted-foreground">{hasCredit ? "The seat is released and the session credit goes back to the customer." : paid ? `The seat is released and the ${paid} paid online goes back to the customer.` : "The seat is released."}</p>
        )}
        <Field label={started && hasCredit ? "Reason (gives the credit back)" : started && paid ? "Reason (returns the money)" : "Reason (optional)"}>
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Keep the seat</Button>
          <Button type="submit" variant="destructive" touch disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Cancel seat</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
