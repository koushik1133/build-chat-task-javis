"use client";

import { useCallback, useEffect, useState } from "react";
import { Gift, Loader2, Plus, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter, Drawer } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { LoadMore, usePagedList } from "@/components/ui/load-more";
import { useDebouncedValue } from "@/components/ui/hooks";
import { api } from "@/components/finance/shared";
import { fmtDate } from "@/lib/money/format";
import { fmtMinorMoney as fmtMoney } from "@/lib/money/minor";
import { cn } from "@/lib/utils";
import { DONATION_METHODS, DONATION_STATUSES } from "@/lib/fundraising/pure";
import type { CampaignDTO } from "@/lib/fundraising/campaigns";
import type { DonationDTO } from "@/lib/fundraising/store";
import type { ReceiptDTO } from "@/lib/fundraising/receipts";
import type { PledgeDTO } from "@/lib/fundraising/pledges";
import { ContactPicker, DONATION_TONE, label, minorOf, type Notify, type PickedContact } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;
const OFFLINE = DONATION_METHODS.filter((m) => m !== "card" && m !== "simulated");

export function DonationsTab({ notify }: { notify: Notify }) {
  const [status, setStatus] = useState("");
  const [campaignId, setCampaignId] = useState("");
  const [method, setMethod] = useState("");
  const [recurring, setRecurring] = useState("");
  const [q, setQ] = useState("");
  const query = useDebouncedValue(q.trim(), 250);
  const [campaigns, setCampaigns] = useState<CampaignDTO[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    api<{ campaigns: CampaignDTO[] }>("/api/fundraising/campaigns?limit=100").then((r) => setCampaigns(r.campaigns)).catch(() => undefined);
  }, []);

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const sp = new URLSearchParams();
      if (status) sp.set("status", status);
      if (campaignId) sp.set("campaign_id", campaignId);
      if (method) sp.set("method", method);
      if (recurring) sp.set("recurring", recurring);
      if (query) sp.set("q", query);
      if (cursor) sp.set("cursor", cursor);
      const r = await api<{ donations: DonationDTO[]; next_cursor: string | null }>(`/api/fundraising/donations?${sp}`);
      return { rows: r.donations, next_cursor: r.next_cursor };
    },
    [status, campaignId, method, recurring, query]
  );
  const list = usePagedList<DonationDTO>(fetchPage);
  const { reload } = list;
  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,10rem))_1fr_auto] lg:items-end">
        <Field label="Status">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {DONATION_STATUSES.map((s) => <option key={s} value={s}>{label(s)}</option>)}
          </Select>
        </Field>
        <Field label="Campaign">
          <Select value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            <option value="">All</option>
            {campaigns.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </Select>
        </Field>
        <Field label="Method">
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            <option value="">All</option>
            {DONATION_METHODS.map((m) => <option key={m} value={m}>{label(m)}</option>)}
          </Select>
        </Field>
        <Field label="Type">
          <Select value={recurring} onChange={(e) => setRecurring(e.target.value)}>
            <option value="">All</option><option value="false">One-off</option><option value="true">Recurring</option>
          </Select>
        </Field>
        <SearchField value={q} onChange={setQ} label="Search donations" placeholder="Donor name or email" className="min-w-0" />
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="icon" touch aria-label="Refresh donations" onClick={() => void reload()} disabled={list.loading}>{list.loading ? spinner : <RefreshCw className="h-4 w-4" aria-hidden />}</Button>
          <Button type="button" touch onClick={() => setAdding(true)}><Plus className="h-4 w-4" aria-hidden /> Record gift</Button>
        </div>
      </div>
      {list.loading ? <Loading label="Loading donations…" /> : list.error ? <ErrorState message={list.error} onRetry={() => void reload()} /> : list.rows.length === 0 ? (
        <Empty icon={<Gift className="h-5 w-5" aria-hidden />} title="No donations match" text="Gifts from the giving page and recorded offline gifts appear here." />
      ) : (
        <>
          <TableScroller label="Donations">
            <table className="w-full min-w-[820px] text-sm">
              <thead className={THEAD}>
                <tr><th className={TH}>Donor</th><th className={TH}>Campaign</th><th className={TH}>Status</th><th className={TH}>Received</th><th className={cn(TH, "text-end")}>Gift</th><th className={cn(TH, "text-end")}>Net</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.rows.map((d) => (
                  <tr key={d.id} className="hover:bg-secondary/40">
                    <td className="max-w-[16rem] px-3 py-2">
                      <button type="button" className="inline-flex min-h-11 max-w-full items-center truncate rounded font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" aria-label={`Open donation from ${d.donor_name ?? d.donor_email ?? "donor"}`} onClick={() => setOpenId(d.id)}>
                        {d.donor_name ?? d.donor_email ?? "Donor"}
                      </button>
                      <p className="truncate text-xs text-muted-foreground">
                        {d.anonymous && "Anonymous · "}{d.recurring_gift_id ? "Recurring · " : ""}{label(d.method)}{d.tribute ? ` · ${d.tribute.kind === "memory" ? "In memory" : "In honour"}` : ""}
                      </p>
                    </td>
                    <td className="max-w-[14rem] truncate px-3 py-2">{d.campaign_title ?? "—"}{d.fund_name ? <span className="block truncate text-xs text-muted-foreground">{d.fund_name}</span> : null}</td>
                    <td className="px-3 py-2"><StatusPill status={d.status} map={DONATION_TONE} label={label(d.status)} />{d.gift_aid && <Pill tone="info" className="ms-1">Gift Aid</Pill>}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">{fmtDate(d.received_at ?? d.created_at)}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(d.total_minor, d.currency)}{d.fee_covered && <span className="block text-xs text-muted-foreground">incl. fee</span>}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(d.net_minor, d.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
          <LoadMore hasMore={Boolean(list.cursor)} loading={list.loadingMore} count={list.rows.length} noun="donations" onMore={list.more} />
        </>
      )}
      {openId && <DonationDrawer id={openId} onClose={() => setOpenId(null)} onChanged={() => void reload()} notify={notify} />}
      {adding && <RecordGiftDialog campaigns={campaigns} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); notify({ tone: "success", text: "Gift recorded and receipted." }); void reload(); }} />}
    </div>
  );
}

function RecordGiftDialog({ campaigns, onClose, onSaved }: { campaigns: CampaignDTO[]; onClose: () => void; onSaved: () => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [contact, setContact] = useState<PickedContact | null>(null);
  const [campaignId, setCampaignId] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState(workspaceCurrency);
  const [method, setMethod] = useState<string>("cheque");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [taxId, setTaxId] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pledges, setPledges] = useState<PledgeDTO[]>([]);
  const [pledgeId, setPledgeId] = useState("");
  const campaign = campaigns.find((c) => c.id === campaignId);
  const pledge = pledges.find((p) => p.id === pledgeId);

  useEffect(() => {
    setPledgeId("");
    setPledges([]);
    if (!contact) return;
    api<{ pledges: PledgeDTO[] }>(`/api/fundraising/pledges?contact_id=${encodeURIComponent(contact.id)}&limit=20`)
      .then((r) => setPledges(r.pledges.filter((p) => p.status === "open" || p.status === "overdue")))
      .catch(() => undefined);
  }, [contact]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!contact) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/fundraising/donations", {
        method: "POST",
        body: JSON.stringify({ contact_id: contact.id, campaign_id: campaignId || null, pledge_id: pledgeId || null, amount_minor: minorOf(amount, pledge?.currency ?? campaign?.currency ?? currency), currency: (pledge?.currency ?? campaign?.currency ?? currency).toUpperCase(), method, received_at: new Date(`${date}T12:00:00Z`).toISOString(), donor_tax_id: taxId.trim() || null, message: message.trim() || null }),
      });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not record the gift");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Record an offline gift" description="Cash, cheque or bank transfer. The donor gets a thank-you and receipt by email." onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Donor" required id="fund-gift-donor"><ContactPicker id="fund-gift-donor" value={contact} onChange={setContact} /></Field>
        {pledges.length > 0 && (
          <Field label="Toward pledge">
            <Select value={pledgeId} onChange={(e) => setPledgeId(e.target.value)}>
              <option value="">Not part of a pledge</option>
              {pledges.map((p) => <option key={p.id} value={p.id}>{fmtMoney(p.remaining_minor, p.currency)} left of {fmtMoney(p.total_minor, p.currency)} ({label(p.schedule)})</option>)}
            </Select>
          </Field>
        )}
        <Field label="Campaign">
          <Select value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            <option value="">No campaign (general)</option>
            {campaigns.map((c) => <option key={c.id} value={c.id}>{c.title} ({c.currency})</option>)}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Amount" required><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
          <Field label="Currency"><Input value={campaign?.currency ?? currency} onChange={(e) => setCurrency(e.target.value)} disabled={Boolean(campaign)} maxLength={3} /></Field>
          <Field label="Received"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Method">
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              {OFFLINE.map((m) => <option key={m} value={m}>{label(m)}</option>)}
            </Select>
          </Field>
          <Field label="Donor tax ID" hint={(campaign?.currency ?? currency).toUpperCase() === "INR" ? "PAN for 80G receipts (optional)" : "Optional. Printed on the receipt."}><Input value={taxId} onChange={(e) => setTaxId(e.target.value)} maxLength={40} /></Field>
        </div>
        <Field label="Note"><Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={2} maxLength={1000} /></Field>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !contact || minorOf(amount, pledge?.currency ?? campaign?.currency ?? currency) <= 0}>{busy && spinner} Record gift</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function DonationDrawer({ id, onClose, onChanged, notify }: { id: string; onClose: () => void; onChanged: () => void; notify: Notify }) {
  const [d, setD] = useState<{ donation: DonationDTO; receipts: ReceiptDTO[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      setD(await api(`/api/fundraising/donations/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function refund() {
    if (!d) return;
    const ok = await confirmDialog({ title: "Refund this gift?", body: `${fmtMoney(d.donation.total_minor, d.donation.currency)} goes back to the donor. Matches are reversed and the receipt is voided.`, confirmLabel: "Refund", tone: "danger" });
    if (!ok) return;
    setBusy(true);
    try {
      await api(`/api/fundraising/donations/${id}`, { method: "POST", body: JSON.stringify({ action: "refund" }) });
      notify({ tone: "success", text: "Gift refunded." });
      await load();
      onChanged();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Refund failed" });
    } finally {
      setBusy(false);
    }
  }

  const x = d?.donation;
  return (
    <Drawer
      labelledBy="fund-donation-title"
      onClose={onClose}
      header={
        <div className="min-w-0">
          <h2 id="fund-donation-title" className="truncate text-base font-semibold">{x ? fmtMoney(x.total_minor, x.currency) : "Donation"}</h2>
          {x && <p className="text-xs text-muted-foreground">{x.donor_name ?? x.donor_email} · <StatusPill status={x.status} map={DONATION_TONE} label={label(x.status)} /></p>}
        </div>
      }
      footer={x?.status === "succeeded" ? <Button variant="outline" touch onClick={() => void refund()} disabled={busy}>{busy && spinner} Refund</Button> : undefined}
    >
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !x || !d ? <Loading label="Loading donation…" /> : (
        <div className="space-y-5 text-sm">
          <dl className="grid grid-cols-2 gap-3">
            <div><dt className="text-xs text-muted-foreground">Gift</dt><dd className="tabular-nums">{fmtMoney(x.amount_minor, x.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Fee {x.fee_covered ? "(covered by donor)" : "(estimated)"}</dt><dd className="tabular-nums">{fmtMoney(x.fee_minor, x.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Charged</dt><dd className="tabular-nums">{fmtMoney(x.total_minor, x.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Net to you</dt><dd className="tabular-nums">{fmtMoney(x.net_minor, x.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Campaign</dt><dd>{x.campaign_title ?? "—"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Fund</dt><dd>{x.fund_name ?? "General"}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Method</dt><dd>{label(x.method)} · {label(x.source)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Received</dt><dd>{fmtDate(x.received_at)}</dd></div>
          </dl>
          {x.tribute && (
            <div className="rounded-md border border-border p-3">
              <p className="font-medium">{x.tribute.kind === "memory" ? "In memory of" : "In honour of"} {x.tribute.name}</p>
              {x.tribute.message && <p className="mt-1 text-muted-foreground">“{x.tribute.message}”</p>}
              {x.tribute.notify_email && <p className="mt-1 text-xs text-muted-foreground">Notice {x.tribute.notified_at ? "sent" : "queued"} to {x.tribute.notify_email}</p>}
            </div>
          )}
          {x.message && <p className="rounded-md bg-secondary/40 p-3">“{x.message}”</p>}
          {x.gift_aid && <p className="text-xs text-muted-foreground">Gift Aid declared{x.gift_aid_claim_id ? " · claimed" : " · not yet claimed"}</p>}
          {x.error && x.status !== "succeeded" && <Banner tone="warn">{x.error}</Banner>}
          <section aria-labelledby="fund-donation-receipts" className="space-y-2">
            <h3 id="fund-donation-receipts" className="text-sm font-semibold">Receipts</h3>
            {d.receipts.length === 0 ? <p className="text-muted-foreground">No receipt.</p> : (
              <ul className="space-y-1">
                {d.receipts.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-2">
                    <a className="underline underline-offset-4" href={`/api/fundraising/receipts/${r.id}?format=pdf`} target="_blank" rel="noopener noreferrer">{r.number}</a>
                    <Pill tone={r.status === "void" ? "neutral" : "success"}>{label(r.status)}</Pill>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
