"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";

/** Owner confirmation of a supporter page (token from the emailed link). */
export function VerifyPage({ org, campaign, page, token, title }: { org: string; campaign: string; page: string; token: string; title: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/give/${encodeURIComponent(org)}/${encodeURIComponent(campaign)}/pages/${encodeURIComponent(page)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      const data = (await res.json().catch(() => null)) as { detail?: string } | null;
      if (!res.ok) throw new Error(data?.detail ?? "This link is not valid or has expired.");
      router.replace(`/give/${org}/${campaign}/p/${page}`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not publish your page.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4 rounded-lg border border-border p-6">
      <h1 className="text-xl font-semibold">Publish “{title}”</h1>
      <p className="text-sm text-muted-foreground">Confirm to make your fundraising page public. Gifts made on it count toward your goal and the campaign.</p>
      {error && <Banner tone="error">{error}</Banner>}
      <Button touch onClick={() => void confirm()} disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Publish my page</Button>
    </div>
  );
}
