"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, CreditCard, Loader2, Plus } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { HoldsSection } from "@/components/payments/holds-section";
import { LoadError } from "@/components/billing/load-error";
import { fetchWithStepUp } from "@/components/security/step-up";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { fmtDate } from "@/lib/money/format";
import { fmtMinorMoney } from "@/lib/money/minor";
import type { AccountDTO, AccountUse } from "@/lib/payments/accounts";
import type { DisputeDTO } from "@/lib/payments/disputes";
import type { PaymentCapabilities } from "@/lib/payments/resolve";

interface RefundRow { id: string; provider: string; source_kind: string; amount_minor: number; currency: string; status: string; origin: string; created_at: string }
type Notice = { tone: "success" | "info" | "error"; text: string };

const NAME = { stripe: "Stripe", razorpay: "Razorpay" } as const;
const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;
const when = (iso: string | null): string => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso)) : "never");

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithStepUp(path, { ...init, cache: "no-store", headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const data = (await res.json().catch(() => null)) as (T & { error?: string; detail?: unknown }) | null;
  if (!res.ok) throw new Error(typeof data?.detail === "string" ? data.detail : data?.error ?? `Request failed (${res.status})`);
  return data as T;
}

function CopyLine({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 break-all rounded bg-secondary/60 px-2 py-1 font-mono text-xs">{value}</code>
      <Button type="button" size="sm" variant="outline" touch aria-label={`Copy ${label}`} onClick={() => void navigator.clipboard.writeText(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }).catch(() => undefined)}>
        {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />} {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

type Modal = { kind: "connect" } | { kind: "keys"; account: AccountDTO } | { kind: "webhook"; account: AccountDTO } | { kind: "disconnect"; account: AccountDTO };

/** The workspace's own payment accounts. Keys go in here and never come back out. */
export default function PaymentSettingsPage() {
  const [accounts, setAccounts] = useState<AccountDTO[] | null>(null);
  const [caps, setCaps] = useState<PaymentCapabilities | null>(null);
  const [canStore, setCanStore] = useState(true);
  const [refunds, setRefunds] = useState<RefundRow[]>([]);
  const [disputes, setDisputes] = useState<DisputeDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await call<{ accounts: AccountDTO[]; capabilities: PaymentCapabilities; can_store_keys: boolean }>("/api/payments/accounts");
      setAccounts(r.accounts);
      setCaps(r.capabilities);
      setCanStore(r.can_store_keys);
      const a = await call<{ refunds: RefundRow[]; disputes: DisputeDTO[] }>("/api/payments/activity").catch(() => null);
      if (a) {
        setRefunds(a.refunds);
        setDisputes(a.disputes);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load payment settings.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function act(a: AccountDTO, body: Record<string, unknown>, done: string) {
    setBusy(a.id);
    try {
      const r = await call<{ account: AccountDTO }>(`/api/payments/accounts/${a.id}`, { method: "POST", body: JSON.stringify(body) });
      setNotice(body.action === "check" && !r.account.last_check_ok ? { tone: "error", text: r.account.last_error ?? "The check failed." } : { tone: "success", text: done });
      await load();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "That did not work." });
    } finally {
      setBusy(null);
    }
  }

  const title = "Payments";
  const description = "Where your customers' money goes. Connect your own Stripe or Razorpay account.";
  if (error) return <PageContainer title={title} description={description}><LoadError message={error} onRetry={() => void load()} /></PageContainer>;
  if (!accounts) return <PageContainer title={title} description={description}><Loading label="Loading payment settings…" /></PageContainer>;

  return (
    <PageContainer title={title} description={description} icon={<CreditCard className="h-5 w-5" aria-hidden />} actions={<Button touch disabled={!canStore} onClick={() => setModal({ kind: "connect" })}><Plus className="h-4 w-4" aria-hidden /> Connect an account</Button>}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>}
      {!canStore && <Banner tone="error">Payment accounts cannot be connected yet, because secure key storage is not set up on this installation. Ask whoever runs it to set CREDENTIAL_ENCRYPTION_KEY.</Banner>}
      {caps?.simulated && <Banner tone="warn">Payments are in test mode because no account is in use. No money moves. Connect an account to get paid.</Banner>}
      {caps && !caps.ready && <Banner tone="warn">No account is in use, so customers cannot pay online.</Banner>}
      {caps?.mode === "test" && <Banner tone="warn">The account in use is in test mode. Anyone with a test card number can mark an invoice as paid.</Banner>}

      <div className="space-y-8">
        {accounts.length === 0 ? (
          <Empty icon={<CreditCard className="h-5 w-5" aria-hidden />} title="No payment account" text="Connect an account to take payments for invoices, orders, bookings, memberships and gifts." />
        ) : (
          <ul className="space-y-4">
            {accounts.map((a) => (
              <li key={a.id} className="rounded-xl border border-border bg-card p-4" aria-busy={busy === a.id || undefined}>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h2 className="flex flex-wrap items-center gap-2 font-semibold">
                      {a.display_name}
                      {a.active && <Pill tone="success">In use</Pill>}
                      {a.mode === "test" && <Pill tone="warning">Test mode</Pill>}
                      {a.status === "needs_webhook" && <Pill tone="warning">Needs the webhook secret</Pill>}
                      {a.status === "disconnected" && <Pill tone="neutral">Disconnected</Pill>}
                    </h2>
                    <p className="mt-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">
                      {NAME[a.provider]}{a.account_ref ? ` · ${a.account_ref}` : ""} · last check {a.last_check_ok === false ? "failed" : when(a.last_checked_at)}
                    </p>
                    {a.last_error && <p className="mt-1 text-sm text-red-600">{a.last_error}</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {a.status === "ready" && !a.active && <Button size="sm" touch disabled={busy !== null} onClick={() => void act(a, { action: "activate" }, `New payments go to ${a.display_name}.`)}>{busy === a.id && spinner} Use this account</Button>}
                    {a.active && <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void act(a, { action: "deactivate" }, "Online payments are off.")}>Stop using</Button>}
                    {a.status !== "disconnected" && <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void act(a, { action: "check" }, "The keys work.")}>Test connection</Button>}
                    <Button size="sm" variant="outline" touch disabled={busy !== null || !canStore} onClick={() => setModal({ kind: "keys", account: a })}>{a.status === "disconnected" ? "Reconnect" : "Replace keys"}</Button>
                    {a.status !== "disconnected" && <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => setModal({ kind: "disconnect", account: a })}>Disconnect</Button>}
                  </div>
                </div>
                {a.status !== "disconnected" && (
                  <div className="mt-4 space-y-2 border-t border-border pt-4 text-sm">
                    <p className="text-xs font-medium text-muted-foreground">Webhook URL (paste it into your provider so payments are recorded here)</p>
                    <CopyLine value={a.webhook_url} label="webhook URL" />
                    <p className="text-xs text-muted-foreground">
                      {a.last_event_at ? `Last event ${a.last_event_type ?? ""} on ${when(a.last_event_at)}.` : "No event has arrived yet."}{" "}
                      {a.has_webhook_secret ? "The signing secret is saved." : "Payments are only recorded once the signing secret is saved."}
                    </p>
                    <details className="text-xs text-muted-foreground">
                      <summary className="cursor-pointer">Events to send</summary>
                      <ul className="mt-1 list-disc ps-5 font-mono">{a.webhook_events.map((e) => <li key={e}>{e}</li>)}</ul>
                    </details>
                    <Button size="sm" variant="outline" touch disabled={busy !== null || !canStore} onClick={() => setModal({ kind: "webhook", account: a })}>{a.has_webhook_secret ? "Replace the signing secret" : "Add the signing secret"}</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}

        <HoldsSection onNotice={setNotice} />

        {disputes.length > 0 && (
          <section aria-labelledby="disputes-h">
            <h2 id="disputes-h" className="mb-2 text-sm font-semibold">Disputes</h2>
            <ul className="divide-y divide-border rounded-xl border border-border bg-card text-sm">
              {disputes.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <span><span className="tabular-nums">{fmtMinorMoney(d.amount_minor, d.currency)}</span> · {d.target_kind}{d.reason ? ` · ${d.reason.replace(/_/g, " ")}` : ""}{d.due_at && d.status === "open" ? ` · answer by ${fmtDate(d.due_at)}` : ""}</span>
                  <Pill tone={d.status === "won" ? "success" : d.status === "open" ? "warning" : d.status === "lost" ? "danger" : "neutral"}>{d.status.charAt(0).toUpperCase() + d.status.slice(1)}</Pill>
                </li>
              ))}
            </ul>
          </section>
        )}
        {refunds.length > 0 && (
          <section aria-labelledby="refunds-h">
            <h2 id="refunds-h" className="mb-2 text-sm font-semibold">Refunds</h2>
            <ul className="divide-y divide-border rounded-xl border border-border bg-card text-sm">
              {refunds.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <span><span className="tabular-nums">{fmtMinorMoney(r.amount_minor, r.currency)}</span> · {r.source_kind} · {fmtDate(r.created_at)}{r.origin === "provider" ? " · made with the provider" : ""}</span>
                  <Pill tone={r.status === "succeeded" ? "success" : r.status === "failed" ? "danger" : "info"}>{r.status === "open" || r.status === "unknown" ? "Being checked" : r.status.charAt(0).toUpperCase() + r.status.slice(1)}</Pill>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {modal && modal.kind === "disconnect" && <DisconnectDialog account={modal.account} onClose={() => setModal(null)} onDone={(t) => { setModal(null); setNotice({ tone: "success", text: t }); void load(); }} />}
      {modal && modal.kind !== "disconnect" && <SecretDialog modal={modal} onClose={() => setModal(null)} onDone={(t) => { setModal(null); setNotice({ tone: "success", text: t }); void load(); }} />}
    </PageContainer>
  );
}

function SecretDialog({ modal, onClose, onDone }: { modal: Exclude<Modal, { kind: "disconnect" }>; onClose: () => void; onDone: (text: string) => void }) {
  const [provider, setProvider] = useState<"stripe" | "razorpay">(modal.kind === "connect" ? "stripe" : modal.account.provider);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const keys = provider === "stripe" ? { provider, secret_key: secret } : { provider, key_id: key, key_secret: secret };
    try {
      if (modal.kind === "connect") {
        await call("/api/payments/accounts", { method: "POST", body: JSON.stringify({ ...keys, ...(name.trim() ? { display_name: name.trim() } : {}) }) });
        onDone("Connected. Now add the webhook URL with your provider and save its signing secret here.");
      } else {
        await call(`/api/payments/accounts/${modal.account.id}`, { method: "POST", body: JSON.stringify(modal.kind === "keys" ? { action: "keys", keys } : { action: "webhook_secret", webhook_secret: secret }) });
        onDone(modal.kind === "keys" ? "The keys were replaced." : "The signing secret was saved.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work.");
      setBusy(false);
    }
  }

  const secretProps = { type: "password", autoComplete: "off", spellCheck: false, value: secret, onChange: (e: React.ChangeEvent<HTMLInputElement>) => setSecret(e.target.value), required: true } as const;
  return (
    <Dialog title={modal.kind === "connect" ? "Connect a payment account" : modal.kind === "keys" ? `Keys of ${modal.account.display_name}` : `Signing secret of ${modal.account.display_name}`} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
        {modal.kind === "connect" && (
          <>
            <Field label="Provider">
              <Select value={provider} onChange={(e) => { setProvider(e.target.value === "razorpay" ? "razorpay" : "stripe"); setSecret(""); }}>
                <option value="stripe">Stripe</option>
                <option value="razorpay">Razorpay</option>
              </Select>
            </Field>
            <Field label="Name (optional)"><Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></Field>
          </>
        )}
        {modal.kind === "webhook" ? (
          <Field label="Signing secret" required hint={provider === "stripe" ? "Starts with whsec_. You see it after adding the webhook URL in Stripe." : "The secret you typed when adding the webhook URL in Razorpay."}><Input {...secretProps} /></Field>
        ) : provider === "stripe" ? (
          <Field label="Restricted key" required hint="In Stripe, open Developers, then API keys, and create a restricted key (it starts with rk_). Give it read access to Balance, and write access to Customers, Checkout Sessions, Payment Methods, PaymentIntents, SetupIntents and Refunds."><Input {...secretProps} /></Field>
        ) : (
          <>
            <Field label="Key id" required><Input value={key} autoComplete="off" spellCheck={false} onChange={(e) => setKey(e.target.value)} required /></Field>
            <Field label="Key secret" required hint="Cards on file work in INR only and need recurring payments enabled on your Razorpay account."><Input {...secretProps} /></Field>
          </>
        )}
        <p className="text-xs text-muted-foreground">Stored encrypted. It is never shown again, here or anywhere else.</p>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !secret.trim() || (modal.kind !== "webhook" && provider === "razorpay" && !key.trim())}>{busy && spinner} {modal.kind === "webhook" ? "Save" : "Check and save"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function DisconnectDialog({ account, onClose, onDone }: { account: AccountDTO; onClose: () => void; onDone: (text: string) => void }) {
  const [use, setUse] = useState<AccountUse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    call<{ use: AccountUse }>(`/api/payments/accounts/${account.id}`).then((r) => live && setUse(r.use)).catch((e: unknown) => live && setError(e instanceof Error ? e.message : "Could not check what uses this account."));
    return () => { live = false; };
  }, [account.id]);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      await call(`/api/payments/accounts/${account.id}`, { method: "DELETE", body: JSON.stringify({ confirm: true }) });
      onDone(`${account.display_name} is disconnected.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work.");
      setBusy(false);
    }
  }
  const lines: Array<[number, string]> = use ? [[use.memberships, "active memberships"], [use.plans, "payment plans"], [use.gifts, "regular gifts"], [use.cards, "saved cards"]] : [];
  const affected = lines.filter(([n]) => n > 0);
  return (
    <Dialog title={`Disconnect ${account.display_name}?`} onClose={onClose}>
      {error && <Banner tone="error">{error}</Banner>}
      {!use && !error ? <Loading label="Checking what uses this account…" /> : use && (
        <div className="space-y-3 text-sm">
          {affected.length > 0 ? (
            <>
              <p>These are charged through this account and stop being charged automatically:</p>
              <ul className="list-disc ps-5">{affected.map(([n, what]) => <li key={what}>{n} {what}</li>)}</ul>
              {use.examples.length > 0 && <p className="text-muted-foreground [overflow-wrap:anywhere]">For example: {use.examples.map((e) => e.label || e.kind).join(", ")}.</p>}
              <p>Members and customers with a payment plan get payment links instead. Regular gifts wait until you reconnect this account or the donor saves another card.</p>
            </>
          ) : <p>Nothing is charged automatically through this account.</p>}
          {use.unsettled > 0 && <Banner tone="warn">{use.unsettled} payments or refunds have no outcome yet. Wait until they are checked, or look them up with your provider.</Banner>}
          <p>Payments taken through it cannot be refunded from here until you reconnect the same account. The saved keys are erased.</p>
        </div>
      )}
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button variant="destructive" touch disabled={busy || !use} onClick={() => void go()}>{busy && spinner} Disconnect</Button>
      </DialogFooter>
    </Dialog>
  );
}
