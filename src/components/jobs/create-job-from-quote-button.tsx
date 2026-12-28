"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/components/finance/shared";

/**
 * "Create job" for an accepted quote. One tap makes the job (its customer, its product lines as parts) and opens it
 * in Dispatch; tapping again opens the same job rather than making a second one.
 *
 * Mount it on the quote row in Billing, only when the quote's status is "accepted":
 *   {q.status === "accepted" && <CreateJobFromQuoteButton quoteId={q.id} quoteNumber={q.number} />}
 */
export function CreateJobFromQuoteButton({ quoteId, quoteNumber, size = "sm" }: { quoteId: string; quoteNumber?: string; size?: "sm" | "default" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ job: { id: string } }>("/api/jobs/from", { method: "POST", body: JSON.stringify({ kind: "quote", id: quoteId }) });
      router.push(`/dispatch?job=${encodeURIComponent(r.job.id)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the job");
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button type="button" variant="outline" size={size} touch disabled={busy} onClick={() => void create()} title="Make a field job from this accepted quote">
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : <Wrench className="h-3.5 w-3.5" aria-hidden />}
        {quoteNumber ? <span>Create job<span className="sr-only"> for quote {quoteNumber}</span></span> : "Create job"}
      </Button>
      {error && (
        <span role="alert" className="text-xs text-destructive">
          {error}
        </span>
      )}
    </span>
  );
}
