"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ItemsTable, PublicShell, StatusPill, type LineItem } from "@/components/billing/shared";
import { publicRequest, useDocI18n } from "@/components/billing/public-doc";
import { docDate, docErrorMessage, docMoney, PublicApiError } from "@/lib/billing/doc-view";
import { shownStatus } from "@/lib/money/credits";

interface PublicInvoice {
  number: string; status: string; business: string; currency: string; items: LineItem[];
  subtotal_minor: number; tax_minor: number; total_minor: number; paid_minor: number; credited_minor: number; outstanding_minor: number; deposit_minor?: number;
  due_at: string | null; notes: string | null; contact_name: string | null;
}

export function InvoiceClient({ token }: { token: string }) {
  const i18n = useDocI18n();
  const { t, tag } = i18n;
  const [inv, setInv] = useState<PublicInvoice | null>(null);
  const [canPay, setCanPay] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await publicRequest<{ invoice: PublicInvoice; can_pay?: boolean }>(`/api/p/invoices/${token}`);
      setInv(data.invoice);
      setCanPay(data.can_pay !== false);
    } catch (e) {
      setError(
        e instanceof PublicApiError && e.code === "not_found"
          ? t("public.doc.linkInvalidOrExpired")
          : e instanceof PublicApiError && e.code === "rate_limited"
            ? t("public.doc.err.rateLimited")
            : t("public.invoice.loadError")
      );
    }
  }, [token, t]);
  useEffect(() => { void load(); }, [load]);

  async function pay() {
    setBusy(true); setError(null);
    try {
      const data = await publicRequest<{ url: string }>(`/api/p/invoices/${token}`, { method: "POST" });
      window.location.href = data.url;
    } catch (e) { setError(docErrorMessage(e, t, "public.invoice.payError")); setBusy(false); }
  }

  if (error && !inv) return <PublicShell title={t("public.invoice.title")}><p role="alert" className="text-sm text-red-600">{error}</p></PublicShell>;
  if (!inv) return <PublicShell title={t("public.invoice.title")}><div role="status" className="flex items-center gap-2 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> {t("public.doc.loading")}</div></PublicShell>;

  const money = (minor: number) => docMoney(minor, inv.currency, tag);
  const outstanding = inv.outstanding_minor;
  const payable = inv.status !== "paid" && inv.status !== "void" && outstanding > 0;

  return (
    <PublicShell business={inv.business} title={t("public.invoice.titleNumbered", { number: inv.number })}>
      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        {shownStatus(inv) !== "sent" && shownStatus(inv) !== "viewed" && <StatusPill status={shownStatus(inv)} />}
        {inv.contact_name && <span>{t("public.invoice.billedTo", { name: inv.contact_name })}</span>}
        {inv.due_at && <span>{t("public.invoice.due", { date: docDate(inv.due_at, i18n) })}</span>}
      </div>
      <ItemsTable items={inv.items} currency={inv.currency} totals={inv} />
      {inv.notes && <p className="mt-4 whitespace-pre-wrap text-sm text-muted-foreground [overflow-wrap:anywhere]">{inv.notes}</p>}
      <section className="mt-8 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4" aria-live="polite">
        <div>
          <p className="font-medium">{payable ? t("public.invoice.outstanding", { amount: money(outstanding) }) : inv.status === "paid" && inv.paid_minor > 0 ? t("public.invoice.paidInFull") : t("public.invoice.noPaymentDue")}</p>
          {inv.credited_minor > 0 && <p className="text-sm text-muted-foreground">{t("public.invoice.credited", { amount: money(inv.credited_minor) })}</p>}
          {Boolean(inv.deposit_minor) && <p className="text-sm text-muted-foreground">{t("public.invoice.depositPaid", { amount: money(inv.deposit_minor ?? 0) })}</p>}
          {inv.paid_minor > 0 && <p className="text-sm text-muted-foreground">{t("public.invoice.paidSoFar", { amount: money(inv.paid_minor) })}</p>}
        </div>
        {payable && !canPay && <p className="text-sm text-muted-foreground" role="status">{t("public.pay.unavailable")}</p>}
        {payable && canPay && <Button touch onClick={() => void pay()} disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.invoice.payNow")}</Button>}
      </section>
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
    </PublicShell>
  );
}
