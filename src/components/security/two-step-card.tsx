"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Smartphone, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useFormat } from "@/components/i18n/provider";
import type { Notice } from "@/app/(app)/settings/security/page";
import { securityFetch } from "./api";
import { Card } from "./card";
import { RecoveryCodes, TwoStepEnrol } from "./two-step-enrol";

interface Status {
  enabled: boolean;
  factors: Array<{ id: string; name: string; created_at: string }>;
  recovery_codes_left: number;
  required_by: string[];
  via_recovery: boolean;
  can_remove_lost: boolean;
}

export function TwoStepCard({ notify }: { notify: (n: Notice) => void }) {
  const fmt = useFormat();
  const confirm = useConfirm();
  const [s, setS] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setS(await securityFetch<Status>("/api/account/two-step"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load two step sign in.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function remove(e: React.FormEvent) {
    e.preventDefault();
    if (!removing || !s) return;
    setBusy(true);
    setDialogError(null);
    try {
      await securityFetch(`/api/account/two-step/factors/${encodeURIComponent(removing.id)}`, "DELETE", s.via_recovery ? {} : { code });
      setRemoving(null);
      setCode("");
      notify({ tone: "success", text: "The authenticator was removed." });
      await load();
    } catch (err) {
      setDialogError(err instanceof Error ? err.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function newCodes() {
    if (!(await confirm({ title: "Replace your recovery codes?", body: "The codes you have now will stop working.", confirmLabel: "Replace" }))) return;
    try {
      setCodes((await securityFetch<{ recovery_codes: string[] }>("/api/account/two-step/codes", "POST", {})).recovery_codes);
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "That did not work. Try again." });
    }
  }

  return (
    <Card title="Two step sign in" text="A code from your phone, on top of your password. API keys and scheduled work are not affected.">
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !s ? (
        <Loading label="Loading two step sign in…" />
      ) : (
        <div className="space-y-4">
          {s.required_by.length > 0 && !s.enabled && <Banner tone="warn">Required by {s.required_by.join(", ")}.</Banner>}
          {s.via_recovery && (
            <Banner tone="warn">
              You signed in with a recovery code. {s.can_remove_lost ? "Remove the authenticator you lost, then add a new one." : "This server cannot remove a lost authenticator by itself, because its account administration key is not set up. Ask whoever runs it."}
            </Banner>
          )}
          {s.factors.length > 0 && (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {s.factors.map((f) => (
                <li key={f.id} className="flex flex-wrap items-center gap-3 p-3">
                  <Smartphone className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">Authenticator app</p>
                    <p className="text-xs text-muted-foreground">Added {fmt.date(f.created_at)}</p>
                  </div>
                  <Button type="button" variant="outline" size="sm" touch disabled={s.via_recovery && !s.can_remove_lost} onClick={() => { setCode(""); setDialogError(null); setRemoving({ id: f.id, name: "Authenticator app" }); }}>
                    <Trash2 className="h-4 w-4" aria-hidden /> Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {s.enabled && (
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span>Recovery codes left:</span>
              <Pill tone={s.recovery_codes_left < 3 ? "warning" : "neutral"}>{s.recovery_codes_left}</Pill>
              <Button type="button" variant="outline" size="sm" touch onClick={() => void newCodes()}>
                Create new codes
              </Button>
            </div>
          )}
          {codes ? (
            <RecoveryCodes codes={codes} onDone={() => { setCodes(null); void load(); }} />
          ) : adding || !s.enabled ? (
            <TwoStepEnrol onDone={() => { setAdding(false); notify({ tone: "success", text: "Two step sign in is on." }); void load(); }} onCancel={s.enabled ? () => setAdding(false) : undefined} />
          ) : (
            !s.via_recovery && (
              <Button type="button" variant="outline" touch onClick={() => setAdding(true)}>
                Add another authenticator
              </Button>
            )
          )}
        </div>
      )}
      {removing && s && (
        <Dialog title="Remove this authenticator?" description="Anyone with your password could then sign in without it, unless you have another one." onClose={() => !busy && setRemoving(null)} size="sm">
          <form onSubmit={(e) => void remove(e)} className="space-y-4">
            {dialogError && <Banner tone="error">{dialogError}</Banner>}
            {!s.via_recovery && (
              <Field label="Code from your authenticator" required>
                <Input data-autofocus="" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required />
              </Field>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" touch onClick={() => setRemoving(null)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" variant="destructive" touch disabled={busy || (!s.via_recovery && code.length !== 6)}>
                {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Remove
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    </Card>
  );
}
