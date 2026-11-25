"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CheckCircle2, Clock, Loader2, PackageCheck, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Skeleton } from "@/components/ui/feedback";
import { useFormat, useT } from "@/components/i18n/provider";
import { PageState, readError, SHOP_WIDTH, ShopNav, Totals, useMoney, useShop } from "@/components/shop/shop-ui";
import { statusLabel } from "@/components/shop/labels";
import { formatAddressLines } from "@/lib/i18n/format";
import type { ShippingAddress } from "@/lib/storefront/pure";
import { cn } from "@/lib/utils";
import { CustomerReturns, type ReturnInfo } from "@/components/shipping/customer-returns";
import type { OrderStatus } from "@/lib/storefront/pure";

interface PublicOrder {
  number: string;
  status: OrderStatus;
  status_label: string;
  customer_name: string;
  customer_email: string;
  shipping_address: ShippingAddress | null;
  shipping_text: string;
  items: Array<{ description: string; qty: number; unit_minor: number; line_minor: number }>;
  subtotal_minor: number;
  tax_minor: number;
  shipping_minor: number;
  total_minor: number;
  currency: string;
  notes: string | null;
  paid_at: string | null;
  fulfilled_at: string | null;
  cancelled_at: string | null;
  created_at: string;
}

const ICON: Record<OrderStatus, React.ReactNode> = {
  pending_payment: <Clock className="h-5 w-5 text-amber-700 dark:text-amber-300" aria-hidden />,
  paid: <CheckCircle2 className="h-5 w-5 text-emerald-700 dark:text-emerald-300" aria-hidden />,
  fulfilled: <PackageCheck className="h-5 w-5 text-emerald-700 dark:text-emerald-300" aria-hidden />,
  cancelled: <XCircle className="h-5 w-5 text-muted-foreground" aria-hidden />,
  refunded: <XCircle className="h-5 w-5 text-muted-foreground" aria-hidden />,
};
const BLURB = {
  pending_payment: "public.shop.order.blurb.pending_payment",
  paid: "public.shop.order.blurb.paid",
  fulfilled: "public.shop.order.blurb.fulfilled",
  cancelled: "public.shop.order.blurb.cancelled",
  refunded: "public.shop.order.blurb.refunded",
} as const satisfies Record<OrderStatus, string>;

type PublicShipmentRow = { carrier: string | null; tracking_number: string | null; status?: string; status_label: string };

export function OrderStatusView() {
  const t = useT();
  const money = useMoney();
  const fmt = useFormat();
  const when = (iso: string) => fmt.date(iso, { dateStyle: "medium", timeStyle: "short" });
  const { org, token } = useParams<{ org: string; token: string }>();
  const { shop } = useShop(org);
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const [canPay, setCanPay] = useState(false);
  const [shipments, setShipments] = useState<PublicShipmentRow[]>([]);
  const [returnInfo, setReturnInfo] = useState<ReturnInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const url = `/api/shop/${encodeURIComponent(org)}/orders/${encodeURIComponent(token)}`;
  const base = `/shop/${encodeURIComponent(org)}`;

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(url, { cache: "no-store" });
      if (res.status === 404) throw new Error(t("public.shop.order.invalidLink"));
      if (!res.ok) throw new Error(await readError(res, t, t("public.shop.order.loadFailed")));
      const json = (await res.json()) as { order: PublicOrder; can_pay: boolean; shipments?: PublicShipmentRow[]; returns?: ReturnInfo | null };
      setOrder(json.order);
      setCanPay(json.can_pay);
      setShipments(json.shipments ?? []);
      setReturnInfo(json.returns ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("public.shop.order.loadFailed"));
    } finally {
      setLoading(false);
    }
  }, [url, t]);
  useEffect(() => {
    void load();
  }, [load]);

  async function payAgain() {
    setPaying(true);
    setError(null);
    try {
      const res = await fetch(url, { method: "POST" });
      if (!res.ok) throw new Error(await readError(res, t, t("public.shop.order.payFailed")));
      const json = (await res.json()) as { pay_url: string };
      window.location.assign(json.pay_url);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("public.shop.order.payFailed"));
      setPaying(false);
    }
  }

  if (loading) {
    return (
      <div role="status" aria-live="polite" aria-busy="true" className={cn(SHOP_WIDTH, "max-w-3xl py-6 sm:py-8")}>
        <div className="h-11" aria-hidden />
        <Skeleton className="h-3 w-12" />
        <Skeleton className="mt-2 h-8 w-48" />
        <Skeleton className="mt-4 h-20 w-full rounded-xl" />
        <div className="mt-6 grid gap-6 sm:grid-cols-[1fr_280px]" aria-hidden>
          <Skeleton className="h-40 w-full rounded-xl" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
        <span className="sr-only">{t("public.shop.order.loading")}</span>
      </div>
    );
  }
  if (error && !order) {
    return (
      <PageState>
        <ErrorState message={error} onRetry={load} />
        <Link href={base} className="mt-4 inline-flex min-h-11 items-center text-sm text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {t("public.shop.backToShop")}
        </Link>
      </PageState>
    );
  }
  if (!order) return null;
  const addressLines = order.shipping_address
    ? formatAddressLines(
        { line1: order.shipping_address.line1, line2: order.shipping_address.line2, city: order.shipping_address.city, region: order.shipping_address.region, postalCode: order.shipping_address.postal_code, country: order.shipping_address.country },
        { locale: fmt.tag }
      )
    : order.shipping_text
      ? [order.shipping_text]
      : [];

  return (
    <>
      <ShopNav org={org} title={shop?.name ?? t("public.shop.title")} units={null} current="order" />
      <div className={cn(SHOP_WIDTH, "max-w-3xl py-6 sm:py-8")}>
        <p className="text-sm text-muted-foreground">{t("public.shop.order.label")}</p>
        <h1 className="break-words text-2xl font-semibold tracking-tight">{order.number}</h1>

        <div className="mt-4 flex flex-wrap items-start gap-3 rounded-xl border border-border bg-card p-4" role="status">
          <span className="mt-0.5 shrink-0">{ICON[order.status]}</span>
          <div className="min-w-0 flex-1 basis-48">
            <p className="font-medium">{statusLabel(t, order.status)}</p>
            {BLURB[order.status] && <p className="text-sm text-muted-foreground">{t(BLURB[order.status])}</p>}
            {order.paid_at && <p className="mt-1 text-xs text-muted-foreground">{t("public.shop.order.paidAt", { date: when(order.paid_at) })}</p>}
            {order.fulfilled_at && <p className="mt-1 text-xs text-muted-foreground">{t("public.shop.order.fulfilledAt", { date: when(order.fulfilled_at) })}</p>}
          </div>
          {canPay && (
            <Button type="button" touch className="w-full shrink-0 sm:ms-auto sm:w-auto" onClick={() => void payAgain()} disabled={paying} aria-busy={paying || undefined}>
              {paying && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}
              {t("public.shop.payAmount", { amount: money(order.total_minor, order.currency) })}
            </Button>
          )}
        </div>
        {error && <Banner tone="error" className="mb-0 mt-3">{error}</Banner>}

        <section className="mt-6 grid gap-6 sm:grid-cols-[minmax(0,1fr)_280px]">
          <div className="min-w-0">
            <h2 className="mb-2 text-sm font-semibold">{t("public.shop.order.items")}</h2>
            <ul className="divide-y divide-border rounded-xl border border-border bg-card text-sm">
              {order.items.map((it, i) => (
                <li key={i} className="flex justify-between gap-3 px-4 py-2.5">
                  <span className="min-w-0 break-words">
                    <span className="tabular-nums text-muted-foreground">{t("public.shop.qtyTimes", { qty: it.qty })}</span> {it.description}
                  </span>
                  <span className="shrink-0 tabular-nums">{money(it.line_minor, order.currency)}</span>
                </li>
              ))}
            </ul>
            <h2 className="mb-2 mt-6 text-sm font-semibold">{t("public.shop.order.delivery")}</h2>
            {addressLines.length > 0 ? (
              <address className="break-words text-sm not-italic text-muted-foreground">
                {addressLines.map((line, i) => (
                  <span key={i} className="block">
                    {line}
                  </span>
                ))}
              </address>
            ) : (
              <p className="text-sm text-muted-foreground">{t("public.shop.order.collection")}</p>
            )}
            {shipments.length > 0 && (
              <>
                <h2 className="mb-2 mt-6 text-sm font-semibold">{t("public.shop.order.tracking")}</h2>
                <ul className="space-y-1 text-sm">
                  {shipments.map((sh, i) => (
                    <li key={i}>
                      <Link href={`/track/${encodeURIComponent(token)}`} className="rounded text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        {[sh.carrier, sh.tracking_number].filter(Boolean).join(" ") || t("public.shop.order.trackPackage")}
                      </Link>{" "}
                      <span className="text-muted-foreground">· {sh.status ? statusLabel(t, sh.status) : sh.status_label}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {returnInfo && (returnInfo.eligible || returnInfo.existing.length > 0) && (
              <CustomerReturns infoUrl={`${url}/returns`} postUrl={`${url}/returns`} initial={returnInfo} onDone={() => void load()} />
            )}
            {order.notes && (
              <>
                <h2 className="mb-2 mt-6 text-sm font-semibold">{t("public.shop.order.notes")}</h2>
                <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{order.notes}</p>
              </>
            )}
          </div>
          <aside className="h-fit rounded-xl border border-border bg-card p-4" aria-label={t("public.shop.order.totals")}>
            <Totals cart={{ ...order, prices_include_tax: false }} showShipping={order.shipping_minor > 0 || Boolean(order.shipping_text)} />
            <p className="mt-3 text-xs text-muted-foreground">
              {t("public.shop.order.placed", { date: when(order.created_at), name: order.customer_name })}
            </p>
            {shop?.support_email && (
              <p className="mt-2 text-xs text-muted-foreground">
                {t("public.shop.questions")}{" "}
                <a href={`mailto:${shop.support_email}?subject=${encodeURIComponent(t("public.shop.order.emailSubject", { number: order.number }))}`} className="rounded underline underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {t("public.shop.emailBrand", { brand: shop.brand_name })}
                </a>
              </p>
            )}
          </aside>
        </section>
        <Link href={base} className="mt-8 inline-flex min-h-11 items-center rounded-md text-sm text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {t("public.shop.backToShop")}
        </Link>
      </div>
    </>
  );
}
