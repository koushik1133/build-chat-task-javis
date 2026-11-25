"use client";

import { useCallback, useEffect, useState } from "react";
import { Landmark, Loader2, Plus, RefreshCw, Unplug } from "lucide-react";
import { fetchWithStepUp } from "@/components/security/step-up";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import type { FeedAccountDTO, FeedLinkDTO } from "@/lib/bankfeeds/feeds";
import type { FeedInstitution } from "@/lib/bankfeeds/types";

/** Connected banks on the Books, Bank tab: connect, choose the ledger account, update now, disconnect. */

interface Data {
  feeds: FeedLinkDTO[];
  institutions: FeedInstitution[];
  options: { provider: string; label: string; simulated: boolean; available: boolean; reason: string | null };
}
interface Bank {
  id: string;
  code: string;
  name: string;
}
type Notify = (n: { tone: "success" | "error"; text: string }) => void;

const BASE = "/api/ledger/bank/feeds";

export function BankFeeds({ banks, notify, onSynced }: { banks: Bank[]; notify: Notify; onSynced: () => Promise<void> }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch(BASE, { cache: "no-store" }).catch(() => null);
    if (!res?.ok) return setError("Could not load bank feeds");
    setData((await res.json()) as Data);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  /** Runs a request and returns its JSON, or null after telling the person what went wrong. */
  async function send<T>(key: string, url: string, init: RequestInit): Promise<T | null> {
    setBusy(key);
    try {
      const res = await fetchWithStepUp(url, { ...init, headers: init.body ? { "Content-Type": "application/json" } : undefined }).catch(() => null);
      if (!res) {
        notify({ tone: "error", text: "The connection was lost. Try again." });
        return null;
      }
      const body = (await res.json().catch(() => ({}))) as { detail?: unknown; error?: string };
      if (!res.ok) {
        notify({ tone: "error", text: typeof body.detail === "string" ? body.detail : "That did not work. Try again." });
        return null;
      }
      return body as T;
    } finally {
      setBusy(null);
    }
  }

  async function sync(a: FeedAccountDTO) {
    const r = await send<{ result: { status: string; inserted: number; duplicates: number; matched: number; error?: string } }>(a.id, `${BASE}/accounts/${a.id}`, { method: "POST" });
    if (!r) return;
    if (r.result.status !== "synced") notify({ tone: "error", text: r.result.error ?? "The bank could not be updated." });
    else notify({ tone: "success", text: `${r.result.inserted} new line${r.result.inserted === 1 ? "" : "s"}, ${r.result.matched} matched${r.result.duplicates ? `, ${r.result.duplicates} already imported` : ""}.` });
    await Promise.all([load(), onSynced()]);
  }

  async function map(a: FeedAccountDTO, patch: { account_id?: string | null; paused?: boolean }) {
    if (await send(a.id, `${BASE}/accounts/${a.id}`, { method: "PATCH", body: JSON.stringify(patch) })) await load();
  }

  async function disconnect(f: FeedLinkDTO) {
    if (!(await confirmDialog({ title: `Disconnect ${f.institution_name}?`, body: "The saved access is erased and no new lines are fetched. Lines that were already imported stay.", confirmLabel: "Disconnect", tone: "danger" }))) return;
    if (await send(f.id, `${BASE}/${f.id}`, { method: "DELETE" })) {
      notify({ tone: "success", text: "Bank disconnected." });
      await load();
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <SkeletonList count={2} itemClassName="h-14" label="Loading bank feeds…" />;
  const live = data.feeds.filter((f) => f.status !== "disconnected");

  return (
    <section aria-labelledby="bank-feeds" className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="bank-feeds" className="flex items-center gap-2 text-sm font-semibold"><Landmark className="h-4 w-4 text-primary" aria-hidden /> Bank feeds</h2>
        <Button variant="outline" touch disabled={!data.options.available} onClick={() => setConnecting(true)}><Plus className="h-4 w-4" aria-hidden /> Connect a bank</Button>
      </div>
      {!data.options.available && data.options.reason && <p className="text-sm text-muted-foreground">{data.options.reason}</p>}
      {data.options.simulated && data.options.available && <p className="text-sm text-muted-foreground">This deployment uses a simulated bank. Its transactions are samples, not real money.</p>}
      {live.length === 0 ? (
        <p className="text-sm text-muted-foreground">No bank is connected. Lines from a connected bank arrive in a statement per month and are matched like an imported file.</p>
      ) : (
        <ul className="space-y-3">
          {live.map((f) => (
            <li key={f.id} className="rounded-lg border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">{f.institution_name} {f.status === "reauth" ? <Pill tone="danger">Connect again</Pill> : f.simulated ? <Pill tone="neutral">Simulated</Pill> : <Pill tone="success">Connected</Pill>}</p>
                <Button size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => void disconnect(f)}><Unplug className="h-4 w-4" aria-hidden /> Disconnect</Button>
              </div>
              {f.last_error && <Banner tone="error" className="mt-2">{f.last_error}</Banner>}
              <ul className="mt-2 space-y-2">
                {f.accounts.map((a) => (
                  <li key={a.id} className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
                    <div className="min-w-0 text-sm">
                      <p className="truncate">{a.name}{a.mask ? ` ••${a.mask}` : ""} <span className="text-muted-foreground">{a.currency}</span></p>
                      <p className="text-xs text-muted-foreground">{a.last_error ?? (a.last_synced_at ? `Updated ${a.last_synced_at.slice(0, 16).replace("T", " ")} UTC` : "Not updated yet")}</p>
                    </div>
                    <div className="flex flex-wrap items-end gap-2">
                      <Field label={`Ledger account for ${a.name}`} className="w-full sm:w-56">
                        <Select value={a.account_id ?? ""} disabled={busy !== null} onChange={(e) => void map(a, { account_id: e.target.value || null })}>
                          <option value="">Not imported</option>
                          {banks.map((b) => <option key={b.id} value={b.id}>{b.code} {b.name}</option>)}
                        </Select>
                      </Field>
                      {a.account_id && <Button variant="outline" touch disabled={busy !== null} onClick={() => void map(a, { paused: a.status !== "paused" })}>{a.status === "paused" ? "Resume" : "Pause"}</Button>}
                      {a.status === "active" && <Button variant="outline" touch disabled={busy !== null} onClick={() => void sync(a)}>{busy === a.id ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />} Update now</Button>}
                    </div>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {connecting && (
        <ConnectDialog
          institutions={data.institutions}
          busy={busy === "connect"}
          onClose={() => setConnecting(false)}
          onConnect={async (institution_id) => {
            // Closed first, so a step up confirmation is the only dialog open.
            setConnecting(false);
            const r = await send<{ feed: FeedLinkDTO }>("connect", BASE, { method: "POST", body: JSON.stringify({ institution_id }) });
            if (!r) return;
            notify({ tone: "success", text: `${r.feed.institution_name} connected. Choose a ledger account for each bank account you want to import.` });
            await load();
          }}
        />
      )}
    </section>
  );
}

function ConnectDialog({ institutions, busy, onClose, onConnect }: { institutions: FeedInstitution[]; busy: boolean; onClose: () => void; onConnect: (id: string) => Promise<void> }) {
  const [id, setId] = useState(institutions[0]?.id ?? "");
  return (
    <Dialog title="Connect a bank" description="Only transactions and balances are read. Access is stored encrypted and can be removed at any time." onClose={onClose} size="sm">
      <Field label="Bank">
        <Select value={id} onChange={(e) => setId(e.target.value)}>
          {institutions.map((i) => <option key={i.id} value={i.id}>{i.name} ({i.country})</option>)}
        </Select>
      </Field>
      <DialogFooter>
        <Button variant="outline" touch onClick={onClose}>Cancel</Button>
        <Button touch disabled={busy || !id} onClick={() => void onConnect(id)}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Connect</Button>
      </DialogFooter>
    </Dialog>
  );
}
