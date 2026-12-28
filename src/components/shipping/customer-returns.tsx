"use client";

import { useCallback, useState } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner } from "@/components/ui/feedback";
import { Input, Select, Textarea } from "@/components/ui/input";
import { useFormat, useLocale, useT, useTn } from "@/components/i18n/provider";
import type { MessageKey } from "@/lib/i18n";

/** Customer-facing return request (order status page and portal). Client-safe: talks to the public routes only. */

export interface ReturnInfo {
  eligible: boolean;
  reason: string | null;
  window_days: number;
  deadline: string | null;
  lines: Array<{ product_id: string | null; description: string; qty_available: number }>;
  existing: Array<{ id: string; status: string; reason: string | null; created_at: string }>;
}

const STATUS_KEY: Record<string, MessageKey> = {
  requested: "public.portal.returns.status.requested",
  approved: "public.portal.returns.status.approved",
  rejected: "public.portal.returns.status.rejected",
  label_sent: "public.portal.returns.status.label_sent",
  received: "public.portal.returns.status.received",
  refunded: "public.portal.returns.status.refunded",
  closed: "public.portal.returns.status.closed",
};

class ReturnApiError extends Error {}

export function CustomerReturns({ infoUrl, postUrl, extraBody, initial, onDone, compact }: { infoUrl: string; postUrl: string; extraBody?: Record<string, unknown>; initial?: ReturnInfo | null; onDone?: () => void; compact?: boolean }) {
  const t = useT();
  const tn = useTn();
  const fmt = useFormat();
  // Server-supplied reasons/details are English; other locales get the catalog line instead.
  const english = useLocale() === "en";
  const [info, setInfo] = useState<ReturnInfo | null>(initial ?? null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const [resolution, setResolution] = useState("refund");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const openDialog = useCallback(async () => {
    setError(null);
    setOpen(true);
    if (info) return;
    setLoading(true);
    try {
      const res = await fetch(infoUrl, { cache: "no-store" });
      if (!res.ok) throw new Error("load_failed");
      const j = (await res.json()) as { returns: ReturnInfo };
      setInfo(j.returns);
    } catch {
      setError(t("public.portal.returns.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [info, infoUrl, t]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!info) return;
    const items = info.lines.flatMap((l) => {
      const q = qty[l.product_id ?? l.description] ?? 0;
      return q > 0 ? [{ product_id: l.product_id, description: l.description, qty: q }] : [];
    });
    if (items.length === 0) return setError(t("public.portal.returns.chooseItem"));
    if (!reason.trim()) return setError(t("public.portal.returns.needReason"));
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(postUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...extraBody, reason, resolution, items }) });
      if (!res.ok) {
        const j = (await res.json().catch(() => null)) as { detail?: string } | null;
        throw new ReturnApiError(
          res.status === 429 ? t("public.common.tooManyRequests") : english && typeof j?.detail === "string" ? j.detail : t("public.portal.returns.submitFailed")
        );
      }
      setSent(true);
      onDone?.();
    } catch (err) {
      setError(err instanceof ReturnApiError ? err.message : t("public.portal.returns.submitFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={compact ? "" : "mt-6"}>
      {info?.existing && info.existing.length > 0 && (
        <ul className="mb-2 space-y-1 text-sm text-muted-foreground" aria-label={t("public.portal.returns.yourReturns")}>
          {info.existing.map((r) => (
            <li key={r.id}>
              {t("public.portal.returns.requestedOn", { date: fmt.date(r.created_at) })}{" "}
              <span className="font-medium text-foreground">{STATUS_KEY[r.status] ? t(STATUS_KEY[r.status]) : r.status.replace(/_/g, " ")}</span>
            </li>
          ))}
        </ul>
      )}
      <Button type="button" variant="outline" touch size={compact ? "sm" : undefined} onClick={() => void openDialog()}>
        <RotateCcw className="me-1.5 h-4 w-4" aria-hidden />
        {t("public.portal.returns.button")}
      </Button>
      {open && (
        <Dialog title={t("public.portal.returns.title")} description={info ? tn("public.portal.returns.window", info.window_days, { count: fmt.number(info.window_days) }) : undefined} onClose={() => setOpen(false)}>
          {loading || !info ? (
            error ? <Banner tone="error">{error}</Banner> : <p role="status" className="py-6 text-center text-sm text-muted-foreground"><Loader2 className="mx-auto h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /><span className="sr-only">{t("public.portal.returns.loading")}</span></p>
          ) : sent ? (
            <div role="status" className="py-4 text-sm">
              <p className="font-medium">{t("public.portal.returns.sentTitle")}</p>
              <p className="mt-1 text-muted-foreground">{t("public.portal.returns.sentText")}</p>
              <DialogFooter><Button type="button" touch onClick={() => setOpen(false)}>{t("public.portal.returns.done")}</Button></DialogFooter>
            </div>
          ) : !info.eligible ? (
            <div className="py-2 text-sm">
              <p>{english && info.reason ? info.reason : t("public.portal.returns.notEligible")}</p>
              <DialogFooter><Button type="button" variant="outline" touch onClick={() => setOpen(false)}>{t("public.portal.returns.close")}</Button></DialogFooter>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              <fieldset className="space-y-2">
                <legend className="mb-1 text-sm font-medium">{t("public.portal.returns.whatItems")}</legend>
                {info.lines.map((l) => {
                  const key = l.product_id ?? l.description;
                  return (
                    <div key={key} className="flex items-center justify-between gap-3 text-sm">
                      <span className="min-w-0 break-words">{l.description}</span>
                      <Input type="number" inputMode="numeric" min={0} max={l.qty_available} value={qty[key] ?? 0} onChange={(e) => setQty((q) => ({ ...q, [key]: Math.min(l.qty_available, Math.max(0, Number(e.target.value) || 0)) }))} aria-label={t("public.portal.returns.qtyLabel", { item: l.description, max: fmt.number(l.qty_available) })} className="w-20 shrink-0" />
                    </div>
                  );
                })}
              </fieldset>
              <Field label={t("public.portal.returns.reason")} required>
                <Textarea dir="auto" value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={1000} required />
              </Field>
              <Field label={t("public.portal.returns.resolution")}>
                <Select value={resolution} onChange={(e) => setResolution(e.target.value)}>
                  <option value="refund">{t("public.portal.returns.refund")}</option>
                  <option value="exchange">{t("public.portal.returns.exchange")}</option>
                  <option value="store_credit">{t("public.portal.returns.storeCredit")}</option>
                </Select>
              </Field>
              {error && <Banner tone="error">{error}</Banner>}
              <DialogFooter>
                <Button type="button" variant="outline" touch onClick={() => setOpen(false)} disabled={busy}>{t("public.portal.returns.cancel")}</Button>
                <Button type="submit" touch disabled={busy} aria-busy={busy || undefined}>{busy && <Loader2 className="me-1.5 h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}{t("public.portal.returns.submit")}</Button>
              </DialogFooter>
            </form>
          )}
        </Dialog>
      )}
    </div>
  );
}
