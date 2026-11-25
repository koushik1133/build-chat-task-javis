"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { fmtDate, fmtMoney } from "@/lib/money/format";

interface Gift {
  amount_minor: number;
  currency: string;
  interval: string;
  status: string;
  next_charge_at: string | null;
  started_at: string;
}

/** Donor self-service for a regular gift (link from the first thank-you email). */
export default function ManageGiftPage() {
  const { org, token } = useParams<{ org: string; token: string }>();
  const [g, setG] = useState<Gift | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const url = `/api/give/${encodeURIComponent(org)}/manage/${encodeURIComponent(token)}`;

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(url);
      const data = (await res.json().catch(() => null)) as { recurring?: Gift } | null;
      if (!res.ok || !data?.recurring) throw new Error(res.status === 404 ? "This link is not valid." : "Could not load your gift.");
      setG(data.recurring);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your gift.");
    }
  }, [url]);
  useEffect(() => {
    void load();
  }, [load]);

  async function act(action: "cancel" | "pause" | "resume") {
    if (action === "cancel" && !window.confirm("Stop your regular gift? No further payments will be taken.")) return;
    setBusy(action);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const data = (await res.json().catch(() => null)) as { recurring?: Gift; detail?: string } | null;
      if (!res.ok || !data?.recurring) throw new Error(data?.detail ?? "That did not work. Please try again.");
      setG(data.recurring);
      setNotice(action === "cancel" ? "Your regular gift has stopped. Thank you for your support." : action === "pause" ? "Your gift is paused." : "Your gift is back on.");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(null);
    }
  }

  const spin = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-10 sm:px-6">
      <h1 className="text-2xl font-semibold">Your regular gift</h1>
      {error ? <ErrorState className="mt-6" message={error} onRetry={() => void load()} /> : !g ? <Loading label="Loading your gift…" /> : (
        <div className="mt-6 space-y-4 rounded-lg border border-border p-5">
          {notice && <Banner tone="info" onDismiss={() => setNotice(null)}>{notice}</Banner>}
          <p className="text-3xl font-semibold tabular-nums">{fmtMoney(g.amount_minor, g.currency)} <span className="text-base font-normal text-muted-foreground">/ {g.interval}</span></p>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-xs text-muted-foreground">Status</dt><dd className="capitalize">{g.status.replace("_", " ")}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Next payment</dt><dd>{g.status === "active" || g.status === "past_due" ? fmtDate(g.next_charge_at) : "—"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Giving since</dt><dd>{fmtDate(g.started_at)}</dd></div>
          </dl>
          <div className="flex flex-wrap gap-2">
            {(g.status === "active" || g.status === "past_due") && <Button variant="outline" touch onClick={() => void act("pause")} disabled={busy !== null}>{busy === "pause" && spin} Pause</Button>}
            {g.status === "paused" && <Button touch onClick={() => void act("resume")} disabled={busy !== null}>{busy === "resume" && spin} Resume</Button>}
            {(g.status === "active" || g.status === "past_due" || g.status === "paused") && <Button variant="outline" touch onClick={() => void act("cancel")} disabled={busy !== null}>{busy === "cancel" && spin} Stop my gift</Button>}
          </div>
        </div>
      )}
    </div>
  );
}
