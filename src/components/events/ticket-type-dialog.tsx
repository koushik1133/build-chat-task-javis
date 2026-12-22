"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { api, fromMinor, toMinor } from "@/components/finance/shared";
import { utcToZonedInput, zonedInputToUtc } from "@/lib/ticketing/pure.shared";
import type { TicketTypeDTO } from "@/lib/ticketing/pure";

/** Create / edit a ticket type: price (fixed or pay-what-you-want), quantity, sales window, per-order limits, hidden + access code, early-bird tier. */
export function TicketTypeDialog({ eventId, currency, timezone, type, onClose, onSaved }: { eventId: string; currency: string; timezone: string; type: TicketTypeDTO | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(type?.name ?? "");
  const [desc, setDesc] = useState(type?.description ?? "");
  const [pricing, setPricing] = useState<string>(type?.pricing ?? "fixed");
  const [price, setPrice] = useState(type ? fromMinor(type.price_minor, currency) : "");
  const [minPrice, setMinPrice] = useState(type?.min_price_minor !== null && type?.min_price_minor !== undefined ? fromMinor(type.min_price_minor, currency) : "");
  const [qty, setQty] = useState(type?.quantity !== null && type?.quantity !== undefined ? String(type.quantity) : "");
  const [start, setStart] = useState(type?.sales_start ? utcToZonedInput(type.sales_start, timezone) : "");
  const [end, setEnd] = useState(type?.sales_end ? utcToZonedInput(type.sales_end, timezone) : "");
  const [minOrder, setMinOrder] = useState(String(type?.min_per_order ?? 1));
  const [maxOrder, setMaxOrder] = useState(String(type?.max_per_order ?? 10));
  const [hidden, setHidden] = useState(type?.hidden ?? false);
  const [code, setCode] = useState("");
  const [tierGroup, setTierGroup] = useState(type?.tier_group ?? "");
  const [tierRank, setTierRank] = useState(String(type?.tier_rank ?? 0));
  const [taxId, setTaxId] = useState(type?.tax_rate_id ?? "");
  const [taxRates, setTaxRates] = useState<Array<{ id: string; name: string; rate_bp: number; active: boolean }>>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ rates: Array<{ id: string; name: string; rate_bp: number; active: boolean }> }>("/api/tax-rates").then((r) => setTaxRates(r.rates.filter((x) => x.active))).catch(() => undefined);
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {
      name: name.trim(),
      description: desc.trim() || null,
      pricing,
      price_minor: toMinor(price || "0", currency),
      min_price_minor: pricing === "pwyw" && minPrice.trim() ? toMinor(minPrice, currency) : null,
      quantity: qty.trim() ? Math.max(0, Number(qty) || 0) : null,
      sales_start: start ? zonedInputToUtc(start, timezone) : null,
      sales_end: end ? zonedInputToUtc(end, timezone) : null,
      min_per_order: Math.max(1, Number(minOrder) || 1),
      max_per_order: Math.max(1, Number(maxOrder) || 10),
      hidden,
      tier_group: tierGroup.trim() || null,
      tier_rank: Math.max(0, Number(tierRank) || 0),
      tax_rate_id: taxId || null,
    };
    if (code.trim() || (!hidden && type?.has_access_code)) body.access_code = hidden ? code.trim() : "";
    try {
      if (type) await api(`/api/ticketing/events/${eventId}/ticket-types/${type.id}`, { method: "PATCH", body: JSON.stringify(body) });
      else await api(`/api/ticketing/events/${eventId}/ticket-types`, { method: "POST", body: JSON.stringify(body) });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={type ? `Edit ${type.name}` : "New ticket type"} description={`Prices in ${currency}; times in ${timezone}.`} onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} placeholder="General admission" /></Field>
          <Field label="Pricing">
            <Select value={pricing} onChange={(e) => setPricing(e.target.value)}><option value="fixed">Fixed price</option><option value="pwyw">Pay what you want / donation</option></Select>
          </Field>
        </div>
        <Field label="Description"><Textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={2} maxLength={1000} /></Field>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label={pricing === "pwyw" ? "Suggested amount" : "Price"} hint="0 = free"><Input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          {pricing === "pwyw" && <Field label="Minimum"><Input inputMode="decimal" value={minPrice} onChange={(e) => setMinPrice(e.target.value)} /></Field>}
          <Field label="Quantity" hint={type ? `${type.sold} sold` : "Blank = unlimited"}><Input type="number" min={0} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
          <Field label="Tax rate">
            <Select value={taxId} onChange={(e) => setTaxId(e.target.value)}><option value="">None</option>{taxRates.map((r) => <option key={r.id} value={r.id}>{r.name} ({(r.rate_bp / 100).toFixed(2)}%)</option>)}</Select>
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Sales start"><Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label="Sales end"><Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          <Field label="Min per order"><Input type="number" min={1} max={50} value={minOrder} onChange={(e) => setMinOrder(e.target.value)} /></Field>
          <Field label="Max per order"><Input type="number" min={1} max={50} value={maxOrder} onChange={(e) => setMaxOrder(e.target.value)} /></Field>
        </div>
        <fieldset className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
          <legend className="px-1 text-xs font-medium">Early-bird ladder</legend>
          <Field label="Tier group" hint="Same group = one tier on sale at a time"><Input value={tierGroup} onChange={(e) => setTierGroup(e.target.value)} maxLength={60} placeholder="e.g. general" /></Field>
          <Field label="Tier order" hint="0 sells first; the next opens when it sells out or its sales end"><Input type="number" min={0} max={100} value={tierRank} onChange={(e) => setTierRank(e.target.value)} /></Field>
        </fieldset>
        <div className="space-y-2">
          <Checkbox checked={hidden} onChange={(e) => setHidden(e.target.checked)} label="Hidden — only offered with an access code" />
          {hidden && <Field label={type?.has_access_code ? "New access code (leave blank to keep the current one)" : "Access code"} required={!type?.has_access_code}><Input value={code} onChange={(e) => setCode(e.target.value)} maxLength={60} required={!type?.has_access_code} autoComplete="off" /></Field>}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Save</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
