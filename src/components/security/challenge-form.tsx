"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { securityFetch } from "./api";
import { SignOutLink } from "./sign-out-link";

type Mode = "code" | "recovery" | "help";

/** The second step after sign in. */
export function ChallengeForm({ next }: { next: string }) {
  const [mode, setMode] = useState<Mode>("code");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [workspaces, setWorkspaces] = useState<Array<{ id: string; name: string }> | null>(null);
  const [asked, setAsked] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== "help" || workspaces) return;
    securityFetch<{ workspaces: Array<{ id: string; name: string }> }>("/api/account/two-step/reset-request")
      .then((d) => setWorkspaces(d.workspaces))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load your workspaces."));
  }, [mode, workspaces]);

  function go(m: Mode) {
    setMode(m);
    setValue("");
    setError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await securityFetch(mode === "code" ? "/api/account/two-step/challenge" : "/api/account/two-step/recovery", "POST", { code: value.trim() });
      window.location.assign(next);
    } catch (err) {
      setValue("");
      setError(err instanceof Error ? err.message : "That did not work. Try again.");
      setBusy(false);
    }
  }

  async function ask(w: { id: string; name: string }) {
    setBusy(true);
    setError(null);
    try {
      await securityFetch("/api/account/two-step/reset-request", "POST", { org_id: w.id });
      setAsked(w.name);
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const link = "min-h-11 rounded-sm text-sm underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div>
      {error && <Banner tone="error">{error}</Banner>}
      {mode === "help" ? (
        <div className="space-y-3 text-sm">
          {asked ? (
            <Banner tone="success">We told {asked}. An administrator there can reset your two step sign in within 24 hours. You will get an email.</Banner>
          ) : workspaces === null ? (
            <p className="text-muted-foreground">Loading your workspaces…</p>
          ) : workspaces.length === 0 ? (
            <p className="text-muted-foreground">No workspace can reset this for you. Use a recovery code, or contact support for your server.</p>
          ) : (
            <>
              <p className="text-muted-foreground">Ask one workspace. Its administrators can then remove your authenticator.</p>
              <ul className="space-y-2">
                {workspaces.map((w) => (
                  <li key={w.id}>
                    <Button type="button" variant="outline" touch className="w-full justify-start" disabled={busy} onClick={() => void ask(w)}>
                      <bdi className="truncate">{w.name}</bdi>
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : (
        <form onSubmit={(e) => void submit(e)} className="space-y-4">
          <Field label={mode === "code" ? "Authenticator code" : "Recovery code"} hint={mode === "code" ? "The 6 digits your authenticator app shows now." : "Each recovery code works once."} required>
            <Input
              key={mode}
              dir="ltr"
              autoFocus
              inputMode={mode === "code" ? "numeric" : "text"}
              autoComplete={mode === "code" ? "one-time-code" : "off"}
              maxLength={mode === "code" ? 6 : 40}
              value={value}
              onChange={(e) => setValue(mode === "code" ? e.target.value.replace(/\D/g, "") : e.target.value)}
              required
            />
          </Field>
          <Button type="submit" touch className="w-full" disabled={busy || (mode === "code" ? value.length !== 6 : value.trim().length < 16)}>
            {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Continue
          </Button>
        </form>
      )}
      <div className="mt-4 flex flex-col items-start">
        {mode !== "code" && (
          <button type="button" className={link} onClick={() => go("code")}>
            Use an authenticator code
          </button>
        )}
        {mode !== "recovery" && (
          <button type="button" className={link} onClick={() => go("recovery")}>
            Use a recovery code
          </button>
        )}
        {mode !== "help" && (
          <button type="button" className={link} onClick={() => go("help")}>
            I lost my authenticator and my codes
          </button>
        )}
        <SignOutLink className={link} />
      </div>
    </div>
  );
}
