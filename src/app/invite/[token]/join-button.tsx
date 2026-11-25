"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n/provider";

export function JoinWorkspaceButton({ token }: { token: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function join() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/team/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (res.ok || res.status === 409) {
        window.location.replace("/");
        return;
      }
      if (res.status === 401) setError(t("public.invite.signedOutError"));
      else if (res.status === 404 || res.status === 400) setError(t("public.invite.invalid"));
      else if (res.status === 410) setError(t("public.invite.expired"));
      else if (res.status === 429) setError(t("public.common.tooManyRequests"));
      else setError(t("public.invite.failed"));
    } catch {
      setError(t("public.common.networkError"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <Button onClick={() => void join()} disabled={busy}>
        {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
        {t("public.invite.join")}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
