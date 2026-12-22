"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Plus, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import type { CampaignDTO } from "@/lib/reputation/campaigns";
import type { ReputationSettings } from "@/lib/reputation/settings";
import { errText, type Notice } from "./shared";

const TRIGGERS: Record<string, string> = { "job.completed": "A job is done", "booking.completed": "A visit is over", "order.fulfilled": "An order is fulfilled", "invoice.paid": "An invoice is paid" };
const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

/** Review request campaigns and the one public link every customer gets. */
export function CampaignsTab({ onNotice }: { onNotice: (n: Notice) => void }) {
  const [items, setItems] = useState<CampaignDTO[] | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [c, s] = await Promise.all([api<{ campaigns: CampaignDTO[] }>("/api/reputation/campaigns"), api<{ settings: ReputationSettings }>("/api/reputation/settings")]);
      setItems(c.campaigns);
      setUrl(s.settings.public_review_url ?? "");
    } catch (e) {
      setError(errText(e, "Could not load campaigns."));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(key: string, fn: () => Promise<unknown>, text: string) {
    setBusy(key);
    try {
      await fn();
      onNotice({ tone: "success", text });
      await load();
    } catch (e) {
      onNotice({ tone: "error", text: errText(e, "Could not save.") });
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!items) return <Loading label="Loading campaigns…" className="rounded-xl border border-border bg-card" />;
  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border bg-card p-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <Field label="Public review link" hint="Every customer gets this same link, whatever they think of you. They can also write to you privately.">
            <Input type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" dir="ltr" />
          </Field>
          <Button touch disabled={busy !== null} onClick={() => void run("url", () => api("/api/reputation/settings", { method: "PUT", body: JSON.stringify({ public_review_url: url.trim() || null }) }), "Link saved.")}>{busy === "url" && spinner} Save</Button>
        </div>
      </section>
      <div className="flex justify-end"><Button touch onClick={() => setOpen(true)}><Plus className="h-4 w-4" aria-hidden /> New review request</Button></div>
      {items.length === 0 ? (
        <Empty icon={<Send className="h-5 w-5" />} title="No review requests yet" text="Ask for a review after a job, a visit, an order or a paid invoice. Only customers who agreed to marketing get a message, and not more often than you allow." />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-card" aria-label="Campaigns">
          {items.map((c) => (
            <li key={c.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{c.name} <Pill tone={c.active ? "success" : "neutral"}>{c.active ? "On" : "Off"}</Pill></p>
                <p className="mt-0.5 text-sm text-muted-foreground">{TRIGGERS[c.trigger_event]} · {c.delay_hours} h later by {c.channel === "sms" ? "text" : "email"} · at most every {c.frequency_cap_days} days</p>
                <p className="mt-0.5 text-sm text-muted-foreground">{c.sent ?? 0} sent · {c.clicked ?? 0} opened the public link · {c.feedback ?? 0} sent a private message · {c.skipped ?? 0} not sent</p>
              </div>
              <Button size="sm" variant="outline" touch disabled={busy !== null} onClick={() => void run(c.id, () => api(`/api/reputation/campaigns/${c.id}`, { method: "PATCH", body: JSON.stringify({ active: !c.active }) }), c.active ? "Campaign is off." : "Campaign is on.")}>{c.active ? "Turn off" : "Turn on"}</Button>
            </li>
          ))}
        </ul>
      )}
      {open && <NewDialog onClose={() => setOpen(false)} onDone={() => { setOpen(false); onNotice({ tone: "success", text: "Campaign created." }); void load(); }} />}
    </div>
  );
}

function NewDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: "", trigger_event: "job.completed", channel: "email", delay_hours: "24", frequency_cap_days: "90" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setBusy(true);
    setError(null);
    try {
      await api("/api/reputation/campaigns", { method: "POST", body: JSON.stringify({ name: f.name.trim(), trigger_event: f.trigger_event, channel: f.channel, delay_hours: Math.round(Number(f.delay_hours)), frequency_cap_days: Math.round(Number(f.frequency_cap_days)) }) });
      onDone();
    } catch (e) {
      setError(errText(e, "Could not create the campaign."));
      setBusy(false);
    }
  }
  return (
    <Dialog title="New review request" onClose={onClose}>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      <div className="space-y-3">
        <Field label="Name" required><Input value={f.name} maxLength={120} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="When"><Select value={f.trigger_event} onChange={(e) => setF({ ...f, trigger_event: e.target.value })}>{Object.entries(TRIGGERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Send by"><Select value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value })}><option value="email">Email</option><option value="sms">Text message</option></Select></Field>
          <Field label="Wait (hours)"><Input type="number" min={0} max={720} value={f.delay_hours} onChange={(e) => setF({ ...f, delay_hours: e.target.value })} /></Field>
          <Field label="At most every (days)" hint="Per customer, across all campaigns."><Input type="number" min={7} max={365} value={f.frequency_cap_days} onChange={(e) => setF({ ...f, frequency_cap_days: e.target.value })} /></Field>
        </div>
        <DialogFooter>
          <Button variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button touch disabled={busy || !f.name.trim()} onClick={() => void go()}>{busy && spinner} Create</Button>
        </DialogFooter>
      </div>
    </Dialog>
  );
}
