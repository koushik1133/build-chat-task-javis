"use client";

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { StepUpMethod } from "@/lib/security/two-step-policy";

/*
 * "Confirm it is you" for dangerous actions. `fetchWithStepUp` behaves like fetch: when the server asks for a fresh
 * proof it opens this dialog and, once confirmed, sends the same request again.
 */

const FIELD: Record<StepUpMethod, { label: string; hint: string; type: string; autoComplete: string; inputMode: "numeric" | "text" }> = {
  totp: { label: "Authenticator code", hint: "The 6 digits your authenticator app shows now.", type: "text", autoComplete: "one-time-code", inputMode: "numeric" },
  recovery_code: { label: "Recovery code", hint: "Each recovery code works once.", type: "text", autoComplete: "off", inputMode: "text" },
  password: { label: "Password", hint: "The password you sign in with.", type: "password", autoComplete: "current-password", inputMode: "text" },
  email_code: { label: "Code from the email", hint: "6 digits. It expires after 10 minutes.", type: "text", autoComplete: "one-time-code", inputMode: "numeric" },
};
const SWITCH: Record<StepUpMethod, string> = { totp: "Use an authenticator code", recovery_code: "Use a recovery code", password: "Use your password", email_code: "Email me a code" };

function StepUpDialog({ onDone }: { onDone: (ok: boolean) => void }) {
  const [info, setInfo] = useState<{ methods: StepUpMethod[]; email: string | null } | null>(null);
  const [method, setMethod] = useState<StepUpMethod | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch("/api/account/step-up", { cache: "no-store" })
      .then(async (r) => {
        const d = (await r.json().catch(() => null)) as { methods?: StepUpMethod[]; email?: string | null; detail?: string } | null;
        if (!live) return;
        if (!r.ok || !d?.methods?.length) return setError(d?.detail ?? "Could not start the confirmation.");
        setInfo({ methods: d.methods, email: d.email ?? null });
        setMethod(d.methods[0]);
      })
      .catch(() => live && setError("The connection was lost. Try again."));
    return () => {
      live = false;
    };
  }, []);

  async function send() {
    setBusy(true);
    setError(null);
    const r = await fetch("/api/account/step-up/send", { method: "POST" }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { detail?: string } | null;
    setBusy(false);
    if (!r?.ok) return setError(d?.detail ?? "The code could not be sent.");
    setSentTo(info?.email ?? "your email");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!method || !value.trim()) return;
    setBusy(true);
    setError(null);
    const r = await fetch("/api/account/step-up", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ method, value: value.trim() }) }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { detail?: string } | null;
    setBusy(false);
    if (!r?.ok) {
      setValue("");
      return setError(d?.detail ?? "That did not work. Try again.");
    }
    onDone(true);
  }

  const f = method ? FIELD[method] : null;
  const needsSend = method === "email_code" && !sentTo;
  return (
    <div data-own-action className="relative z-[60]">
      <Dialog title="Confirm it is you" description="This action needs a fresh confirmation. It stays open for 10 minutes." onClose={() => !busy && onDone(false)} size="sm">
        {error && <Banner tone="error">{error}</Banner>}
        {!info || !f || !method ? (
          error ? null : <Loading label="Checking how you can confirm…" />
        ) : (
          <form onSubmit={(e) => void submit(e)} className="space-y-4">
            {sentTo && method === "email_code" && <Banner tone="success">We sent a code to {sentTo}.</Banner>}
            {needsSend ? (
              <Button type="button" touch className="w-full" onClick={() => void send()} disabled={busy}>
                {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Email me a code
              </Button>
            ) : (
              <Field label={f.label} hint={f.hint} required>
                <Input key={method} data-autofocus="" dir="ltr" type={f.type} inputMode={f.inputMode} autoComplete={f.autoComplete} value={value} onChange={(e) => setValue(e.target.value)} maxLength={128} required />
              </Field>
            )}
            <div className="flex flex-wrap gap-x-4">
              {info.methods
                .filter((m) => m !== method)
                .map((m) => (
                  <button key={m} type="button" className="min-h-11 rounded-sm text-sm underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => { setMethod(m); setValue(""); setError(null); }}>
                    {SWITCH[m]}
                  </button>
                ))}
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" touch onClick={() => onDone(false)} disabled={busy}>
                Cancel
              </Button>
              {!needsSend && (
                <Button type="submit" touch disabled={busy || !value.trim()}>
                  {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Confirm
                </Button>
              )}
            </DialogFooter>
          </form>
        )}
      </Dialog>
    </div>
  );
}

let open: Promise<boolean> | null = null;

/** Show the dialog. Requests that need it at the same time share one. */
export function confirmStepUp(): Promise<boolean> {
  if (typeof document === "undefined") return Promise.resolve(false);
  open ??= new Promise<boolean>((resolve) => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      open = null;
      resolve(ok);
      setTimeout(() => {
        root.unmount();
        host.remove();
      }, 0);
    };
    root.render(<StepUpDialog onDone={finish} />);
  });
  return open;
}

/** fetch(), plus the confirmation when the server asks for one. Cancelling returns the original 403. */
export async function fetchWithStepUp(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status !== 403) return res;
  const body = (await res.clone().json().catch(() => null)) as { error?: string } | null;
  if (body?.error !== "step_up_required") return res;
  return (await confirmStepUp()) ? fetch(url, init) : res;
}
