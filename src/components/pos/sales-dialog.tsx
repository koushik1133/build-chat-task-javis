"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Minus, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { useDebouncedValue } from "@/components/ui/hooks";
import { Checkbox, Input } from "@/components/ui/input";
import { StatusPill } from "@/components/ui/pill";
import { useCanEdit } from "@/components/billing/use-can-edit";
import { formatMoney } from "@/lib/money/items.shared";
import { newClientUuid } from "@/lib/pos/offline";
import type { ReplacementCard } from "@/lib/engagement/giftcards";
import type { SaleDTO } from "@/lib/pos/sales";
import { METHOD_LABEL, posFetch, PosApiError } from "./api";
import { canRefund, canVoid, giveBack, moneyOwed, refundableQty, refundIdFor, refundPreview, replacementText, voidedMoney, type MoneyOwed } from "./refund";
import { ManagerApproval } from "./staff-pin";

const TONES = { completed: "success", voided: "neutral", refunded: "warning", partially_refunded: "warning" } as const;
const when = (s: SaleDTO) => new Date(s.completed_at ?? s.created_at).toLocaleString();
type Approval = { staff_id: string; pin: string };
/** `retry` only sends money back that could not be returned earlier. */
type Action = { kind: "refund" | "void"; refundId?: string; retry?: MoneyOwed["money"]; body: Record<string, unknown> };
type Refund = SaleDTO["refunds"][number];

/** New gift cards given for ones that no longer work. The codes exist only in this answer, so they stay until the sale is closed. */
function NewCards({ saleId, cards }: { saleId: string; cards: ReplacementCard[] }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const send = async (code: string) => {
    if (!email.includes("@")) return setSent("Enter an email address");
    setSending(true);
    try {
      const r = await posFetch<{ ok: boolean }>(`/api/pos/sales/${encodeURIComponent(saleId)}/gift-card/email`, { json: { code, to: email.trim() } });
      setSent(r.ok ? `Gift card code sent to ${email.trim()}` : "The code could not be emailed. Write it down for the customer.");
    } catch (e) {
      setSent(e instanceof Error ? e.message : "Could not send");
    } finally {
      setSending(false);
    }
  };
  return (
    <section className="space-y-2 rounded-lg border border-border p-3 text-sm" aria-label="New gift card for the customer">
      {cards.map((c) => (
        <div key={c.card_id} role="alert">
          <p>{replacementText(c)}</p>
          {c.code && (
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="select-all break-all font-mono text-base tracking-wide">{c.code}</span>
              <Button type="button" variant="outline" className="h-12" disabled={sending} onClick={() => void send(c.code as string)}>Email this code</Button>
            </div>
          )}
        </div>
      ))}
      {cards.some((c) => c.code) && (
        <>
          <Input aria-label="Email address for the gift card code" type="email" inputMode="email" placeholder="Email address (optional)" value={email} onChange={(e) => setEmail(e.target.value)} className="h-12" />
          <p className="text-xs text-muted-foreground">The code is shown only now. Write it down for the customer or email it before you close this sale.</p>
        </>
      )}
      {sent && <p role="status">{sent}</p>}
    </section>
  );
}

/** Recent sales on this register, or any receipt number, with refund and void. */
export function SalesDialog({ registerId, sessionId, staffToken, onClose, onChanged }: { registerId: string; sessionId: string; staffToken: string | null; onClose: () => void; onChanged: () => void }) {
  const [q, setQ] = useState("");
  const search = useDebouncedValue(q.trim());
  const [rows, setRows] = useState<SaleDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const request = useRef(0);
  const load = useCallback(() => {
    const mine = ++request.current;
    setError(null);
    // A receipt may be from another till, so a search looks at all of them.
    const sp = new URLSearchParams(search ? { q: search, limit: "50" } : { register_id: registerId, limit: "50" });
    void posFetch<{ sales: SaleDTO[] }>(`/api/pos/sales?${sp}`)
      .then((r) => { if (mine === request.current) setRows(r.sales); })
      .catch((e: unknown) => { if (mine === request.current) setError(e instanceof Error ? e.message : "Could not load sales"); });
  }, [search, registerId]);
  useEffect(load, [load]);

  if (openId) return <SaleDetail id={openId} registerId={registerId} sessionId={sessionId} staffToken={staffToken} onClose={onClose} onBack={() => { setOpenId(null); load(); }} onChanged={onChanged} />;
  return (
    <Dialog title="Recent sales" description="Open a sale to refund or void it, or to get its receipt." onClose={onClose}>
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input aria-label="Find a sale by receipt number" placeholder="Receipt number" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" className="h-12 pl-9" />
        </div>
        {error ? <ErrorState message={error} onRetry={load} /> : !rows ? <Loading label="Loading sales…" /> : rows.length === 0 ? (
          <Empty title={search ? "No sale with that number" : "No sales yet"} text={search ? "Check the number printed on the receipt." : "Sales on this register appear here."} />
        ) : (
          <>
            <ul className="divide-y divide-border">
              {rows.map((s) => (
                <li key={s.id}>
                  <button type="button" className="flex min-h-14 w-full items-center justify-between gap-3 py-2 text-left" onClick={() => setOpenId(s.id)}>
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2 font-medium">{s.number ?? "Sale"}{s.status !== "completed" && <StatusPill status={s.status} map={TONES} />}</span>
                      <span className="block text-xs text-muted-foreground">{when(s)}</span>
                    </span>
                    <span className="shrink-0 tabular-nums">{formatMoney(s.total_minor, s.currency)}</span>
                  </button>
                </li>
              ))}
            </ul>
            {rows.length === 50 && <p className="text-xs text-muted-foreground">Showing the latest 50. Search by receipt number to find an older sale.</p>}
          </>
        )}
      </div>
    </Dialog>
  );
}

function SaleDetail({ id, registerId, sessionId, staffToken, onClose, onBack, onChanged }: { id: string; registerId: string; sessionId: string; staffToken: string | null; onClose: () => void; onBack: () => void; onChanged: () => void }) {
  const canEdit = useCanEdit("pos");
  const [sale, setSale] = useState<SaleDTO | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [qty, setQty] = useState<number[]>([]);
  const [restock, setRestock] = useState(true);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "warn"; text: string } | null>(null);
  const [approval, setApproval] = useState<Action | null>(null);
  const [newCards, setNewCards] = useState<ReplacementCard[]>([]);
  // Set before anything is asked or sent, so a second tap can never send the same refund twice.
  const working = useRef(false);
  const lastRefund = useRef<{ key: string; id: string } | null>(null);

  // The buttons are at the bottom of a list that scrolls; what happened is shown at the top.
  const noticeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice) noticeRef.current?.scrollIntoView({ block: "center" });
  }, [notice]);

  const load = useCallback(async () => {
    // Nothing can be refunded from an out-of-date copy: it is dropped until the fresh one arrives.
    setSale(null);
    setQty([]);
    setLoadError(null);
    try {
      const fresh = (await posFetch<{ sale: SaleDTO }>(`/api/pos/sales/${encodeURIComponent(id)}`)).sale;
      setSale(fresh);
      return fresh;
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Could not load the sale");
      return null;
    }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  const m = (v: number) => formatMoney(v, sale?.currency ?? "USD");
  const preview = sale ? refundPreview(sale, qty) : null;
  const voidable = Boolean(sale && canEdit && canVoid(sale, sessionId));
  const refundable = Boolean(sale && canEdit && canRefund(sale));

  const owed = sale ? moneyOwed(sale) : [];

  /** Say what happened and what the cashier has to do with the money. */
  const finish = (action: Action, done: SaleDTO, refund: Refund | undefined, duplicate = false) => {
    setApproval(null);
    setSale(done);
    setQty([]);
    setReason("");
    lastRefund.current = null;
    const all = refund ? refund.tenders : voidedMoney(done.payments);
    // The rest of the money was dealt with the first time: only say what became of this part.
    const money = action.retry ? all.filter((t) => action.retry?.some((r) => r.method === t.method)) : all;
    const amount = formatMoney(refund?.amount_minor ?? 0, done.currency);
    const what = action.retry ? [] : [action.kind === "void" ? "Sale voided." : duplicate ? `This refund of ${amount} had already gone through. Give the money back only once.` : `Refunded ${amount}.`];
    setNotice({ tone: money.some((t) => t.returned === false) ? "warn" : "success", text: [...what, ...giveBack(money, done.currency, done.register_id === registerId)].join(" ") });
    onChanged();
  };

  const send = async (action: Action, approve?: Approval) => {
    setBusy(true);
    setNotice(null);
    try {
      const r = await posFetch<{ sale: SaleDTO; refund?: Refund; duplicate?: boolean; gift_cards?: ReplacementCard[] }>(`/api/pos/sales/${encodeURIComponent(id)}/${action.kind}`, {
        json: { ...action.body, ...(action.refundId ? { refund_id: action.refundId } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}), ...(staffToken ? { staff_token: staffToken } : {}), ...(approve ? { approval: approve } : {}) },
      });
      const made = r.gift_cards ?? [];
      if (made.length > 0) setNewCards((had) => [...had.filter((h) => !made.some((n) => n.card_id === h.card_id && n.code)), ...made.filter((n) => n.code || !had.some((h) => h.card_id === n.card_id))]);
      finish(action, r.sale, r.refund, r.duplicate);
    } catch (e) {
      if (e instanceof PosApiError && e.code === "approval_required") {
        setApproval(action);
      } else {
        setApproval(null);
        if (!(e instanceof PosApiError) || e.status >= 500) {
          // It may have gone through: show the sale as it is now rather than inviting a second try.
          setNotice({ tone: "warn", text: "No clear answer came back. Check the sale below before you try again." });
          const fresh = await load();
          const recorded = fresh?.refunds.find((x) => x.id === action.refundId);
          if (fresh && (action.kind === "void" ? fresh.status === "voided" : recorded)) finish(action, fresh, recorded);
        } else {
          setNotice({ tone: "error", text: e.message });
          if (["conflict", "not_refundable", "not_voidable", "refund_id_used"].includes(e.code)) await load();
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const once = async (run: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    try {
      await run();
    } finally {
      working.current = false;
    }
  };

  const refund = () =>
    once(async () => {
      if (!preview) return;
      if (!(await confirmDialog({ title: `Refund ${m(preview.amount_minor)}?`, body: `${giveBack(preview.tenders, sale?.currency ?? "USD", sale?.register_id === registerId).join(" ")} This cannot be undone.`, confirmLabel: "Refund", tone: "danger" }))) return;
      lastRefund.current = refundIdFor(lastRefund.current, preview.lines, newClientUuid);
      await send({ kind: "refund", refundId: lastRefund.current.id, body: { lines: preview.lines, restock } });
    });
  const returnMoney = (o: MoneyOwed) =>
    once(() => send(o.refund ? { kind: "refund", refundId: o.refund.id, retry: o.money, body: { lines: o.refund.items.map(({ line, qty: n }) => ({ line, qty: n })) } } : { kind: "void", retry: o.money, body: {} }));
  const voidIt = () =>
    once(async () => {
      if (!(await confirmDialog({ title: `Void ${sale?.number ?? "this sale"}?`, body: "The whole sale is cancelled, its items go back into stock and all the money is given back. This cannot be undone.", confirmLabel: "Void sale", tone: "danger" }))) return;
      await send({ kind: "void", body: {} });
    });

  if (approval)
    return (
      <ManagerApproval
        description={approval.kind === "void" ? "Voiding this sale needs a manager." : "This refund needs a manager."}
        onClose={() => { if (!busy) setApproval(null); }}
        onApprove={(a) => void once(() => send(approval, a))}
      />
    );

  return (
    <Dialog title={sale?.number ?? "Sale"} description={sale ? when(sale) : undefined} onClose={() => { if (!busy) onClose(); }} size="lg">
      <div className="space-y-4">
        <Button type="button" variant="ghost" className="min-h-12" disabled={busy} onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden="true" />All sales</Button>
        <div ref={noticeRef}>{notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>}</div>
        {loadError ? <ErrorState message={loadError} onRetry={() => void load()} /> : !sale ? <Loading label="Loading the sale…" /> : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <StatusPill status={sale.status} map={TONES} />
              <Button asChild variant="outline" className="min-h-12"><a href={`/api/pos/sales/${encodeURIComponent(sale.id)}/receipt`} target="_blank" rel="noopener noreferrer">Receipt PDF</a></Button>
            </div>
            {newCards.length > 0 && <NewCards saleId={sale.id} cards={newCards} />}
            {owed.map((o) => (
              <div key={o.refund?.id ?? "void"} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                <span className="min-w-0 flex-1 basis-40">{o.money.map((t) => `${m(t.amount_minor)} has not gone back to: ${(METHOD_LABEL[t.method] ?? t.method).toLowerCase()}.`).join(" ")}</span>
                {canEdit && <Button type="button" variant="outline" className="h-12" disabled={busy} onClick={() => void returnMoney(o)}>{busy ? "Working…" : "Try again"}</Button>}
              </div>
            ))}
            <ul className="divide-y divide-border rounded-lg border border-border" aria-label="Items on this sale">
              {sale.items.map((l, i) => {
                const max = refundableQty(l);
                const n = qty[i] ?? 0;
                const set = (v: number) => setQty(sale.items.map((_, j) => (j === i ? Math.min(max, Math.max(0, v)) : (qty[j] ?? 0))));
                return (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                    <span className="min-w-0 flex-1 basis-40">
                      <span className="block font-medium [overflow-wrap:anywhere]">{l.qty} × {l.name}</span>
                      <span className="block text-xs text-muted-foreground">{m(l.total_minor)}{l.refunded_qty > 0 ? ` · ${l.refunded_qty} refunded` : ""}{l.gift_card ? " · Gift card: void it under Engagement, gift cards" : ""}</span>
                    </span>
                    {refundable && max > 0 && (
                      <span className="flex items-center gap-2">
                        <button type="button" className="flex h-12 w-12 items-center justify-center rounded-lg border border-border disabled:opacity-40" aria-label={`Refund one less ${l.name}`} disabled={busy || n === 0} onClick={() => set(n - 1)}><Minus className="h-4 w-4" aria-hidden="true" /></button>
                        <span className="w-16 text-center tabular-nums" aria-live="polite" aria-label={`${n} of ${max} ${l.name} to refund`}>{n} of {max}</span>
                        <button type="button" className="flex h-12 w-12 items-center justify-center rounded-lg border border-border disabled:opacity-40" aria-label={`Refund one more ${l.name}`} disabled={busy || n >= max} onClick={() => set(n + 1)}><Plus className="h-4 w-4" aria-hidden="true" /></button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
            <dl className="grid grid-cols-2 gap-y-1 text-sm">
              {sale.tip_minor > 0 && (<><dt className="text-muted-foreground">Tip</dt><dd className="text-right tabular-nums">{m(sale.tip_minor)}</dd></>)}
              <dt className="font-semibold">Total</dt><dd className="text-right font-semibold tabular-nums">{m(sale.total_minor)}</dd>
              {sale.payments.map((p) => (
                <div key={p.id} className="contents"><dt className="text-muted-foreground">Paid by {(METHOD_LABEL[p.method] ?? p.method).toLowerCase()}</dt><dd className="text-right tabular-nums">{m(p.amount_minor)}</dd></div>
              ))}
              {sale.refunded_minor > 0 && (<><dt className="text-muted-foreground">Refunded</dt><dd className="text-right tabular-nums">-{m(sale.refunded_minor)}</dd></>)}
            </dl>
            {sale.refunds.length > 0 && (
              <section aria-label="Refunds on this sale" className="text-sm">
                <h3 className="font-medium">Refunds</h3>
                <ul>{sale.refunds.map((r) => <li key={r.id} className="flex justify-between gap-3"><span className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{new Date(r.created_at).toLocaleString()}{r.reason ? ` · ${r.reason}` : ""}</span><span className="tabular-nums">-{m(r.amount_minor)}</span></li>)}</ul>
              </section>
            )}
            {(refundable || voidable) && (
              <div className="space-y-3">
                {refundable && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <Button type="button" variant="outline" className="h-12" disabled={busy} onClick={() => setQty(sale.items.map(refundableQty))}>Choose everything</Button>
                    <Checkbox label="Put the items back into stock" checked={restock} disabled={busy} onChange={(e) => setRestock(e.target.checked)} />
                  </div>
                )}
                <div>
                  <label className="block text-sm" htmlFor="pos-refund-reason">Reason (optional)</label>
                  <Input id="pos-refund-reason" value={reason} maxLength={500} disabled={busy} onChange={(e) => setReason(e.target.value)} className="h-12" />
                </div>
                {voidable && <p className="text-xs text-muted-foreground">Void cancels the whole sale. It is only possible until the till is closed.</p>}
              </div>
            )}
          </>
        )}
      </div>
      {(refundable || voidable) && (
        <DialogFooter>
          {voidable && <Button type="button" variant="outline" className="h-12" disabled={busy} onClick={() => void voidIt()}>Void sale</Button>}
          {refundable && <Button type="button" variant="destructive" className="h-12" disabled={busy || !preview} onClick={() => void refund()}>{busy ? "Working…" : preview ? `Refund ${m(preview.amount_minor)}` : "Refund"}</Button>}
        </DialogFooter>
      )}
    </Dialog>
  );
}
