"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { SignOutLink } from "./sign-out-link";
import { TwoStepEnrol } from "./two-step-enrol";

/** Shown when the active workspace requires two step and the person has not set it up. */
export function SetupGate({ next, personalOrgId, others }: { next: string; personalOrgId: string | null; others: Array<{ id: string; name: string }> }) {
  const [error, setError] = useState<string | null>(null);
  async function switchTo(orgId: string) {
    setError(null);
    const r = await fetch("/api/orgs/switch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orgId }) }).catch(() => null);
    if (r?.ok) window.location.assign("/home");
    else setError("Could not switch workspace. Try again.");
  }
  const list = others.filter((o) => o.id !== personalOrgId);
  const personal = others.find((o) => o.id === personalOrgId);
  return (
    <div className="space-y-6">
      {error && <Banner tone="error">{error}</Banner>}
      <TwoStepEnrol onDone={() => window.location.assign(next)} />
      <div className="border-t border-border pt-4">
        {(personal || list.length > 0) && (
          <>
            <p className="mb-2 text-sm text-muted-foreground">Or work somewhere else for now:</p>
            <ul className="space-y-2">
              {[...(personal ? [personal] : []), ...list].map((o) => (
                <li key={o.id}>
                  <Button type="button" variant="outline" touch className="w-full justify-start" onClick={() => void switchTo(o.id)}>
                    <bdi className="truncate">{o.name}</bdi>
                  </Button>
                </li>
              ))}
            </ul>
          </>
        )}
        <SignOutLink className="mt-2 min-h-11 rounded-sm text-sm underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" />
      </div>
    </div>
  );
}
