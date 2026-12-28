"use client";

import { useState } from "react";
import { Check, Copy, Download, Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input } from "@/components/ui/input";
import { securityFetch } from "./api";

interface Start { factorId: string; qr: string; secret: string }

/** Recovery codes, shown once. The person has to say they saved them before moving on. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const text = codes.join("\n");
  function download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([`${text}\n`], { type: "text/plain" }));
    a.download = "recovery-codes.txt";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5_000);
  }
  return (
    <div className="space-y-4">
      <Banner tone="warn">Save these codes now. Each one signs you in once if you lose your authenticator. They are not shown again.</Banner>
      <ul className="grid gap-1.5 rounded-lg bg-muted p-3 font-mono text-sm sm:grid-cols-2" dir="ltr" aria-label="Recovery codes">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" touch onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false))}>
          {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? "Copied" : "Copy"}
        </Button>
        <Button type="button" variant="outline" size="sm" touch onClick={download}>
          <Download className="h-4 w-4" aria-hidden /> Download
        </Button>
      </div>
      <Checkbox label="I saved my recovery codes" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
      <Button type="button" touch className="w-full sm:w-auto" disabled={!saved} onClick={onDone}>
        Done
      </Button>
    </div>
  );
}

/** Add an authenticator: scan or type the key, confirm a code, save the recovery codes. */
export function TwoStepEnrol({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [start, setStart] = useState<Start | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} />;

  return (
    <div className="space-y-4">
      {error && <Banner tone="error">{error}</Banner>}
      {!start ? (
        <>
          <p className="text-sm text-muted-foreground">You need an authenticator app on your phone. Any app that shows 6 digit codes works.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" touch disabled={busy} onClick={() => void run(async () => setStart(await securityFetch<Start>("/api/account/two-step/enroll", "POST", {})))}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <ShieldCheck className="h-4 w-4" aria-hidden />} Set up two step sign in
            </Button>
            {onCancel && (
              <Button type="button" variant="ghost" touch onClick={onCancel} disabled={busy}>
                Cancel
              </Button>
            )}
          </div>
        </>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await securityFetch<{ recovery_codes: string[] | null }>("/api/account/two-step/verify", "POST", { factor_id: start.factorId, code: code.trim() });
              if (r.recovery_codes) setCodes(r.recovery_codes);
              else onDone();
            });
          }}
        >
          <ol className="list-decimal space-y-4 ps-5 text-sm">
            <li>
              <p>Scan this with your authenticator app.</p>
              {/* eslint-disable-next-line @next/next/no-img-element -- data URI from the sign in service */}
              <img src={start.qr} alt="QR code to add this account to your authenticator app" width={180} height={180} className="mt-2 rounded-lg border border-border bg-white p-2" />
            </li>
            <li>
              <p>Cannot scan? Type this key into the app instead.</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code dir="ltr" className="min-w-0 break-all rounded-md bg-muted px-2 py-1 text-xs">{start.secret}</code>
                <Button type="button" variant="outline" size="sm" touch aria-label="Copy the key" onClick={() => void navigator.clipboard.writeText(start.secret).then(() => setCopied(true), () => setCopied(false))}>
                  {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
                </Button>
              </div>
            </li>
            <li>
              <Field label="Enter the 6 digit code it shows" required>
                <Input dir="ltr" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required className="max-w-40" />
              </Field>
            </li>
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" touch disabled={busy || code.length !== 6}>
              {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Confirm
            </Button>
            {onCancel && (
              <Button type="button" variant="ghost" touch onClick={onCancel} disabled={busy}>
                Cancel
              </Button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
