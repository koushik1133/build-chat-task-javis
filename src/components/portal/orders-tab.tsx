"use client";

import { ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/ui/pill";
import { useT } from "@/components/i18n/provider";
import type { PortalData } from "@/lib/portal";
import { EmptyNote, Section, usePortalFormat, useStatusLabel } from "./portal-ui";
import { CustomerReturns } from "@/components/shipping/customer-returns";

const TONE = { paid: "success", fulfilled: "success", pending_payment: "warning", cancelled: "danger", refunded: "neutral" } as const;

export function OrdersTab({ data, token }: { data: PortalData; token?: string }) {
  const t = useT();
  const f = usePortalFormat();
  const statusLabel = useStatusLabel();
  return (
    <Section icon={ShoppingBag} title={t("public.portal.orders.title")} id="ord-list">
      {data.orders.length === 0 ? (
        <EmptyNote text={t("public.portal.orders.none")} />
      ) : (
        <ul className="divide-y divide-border/60">
          {data.orders.map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div>
                <div className="font-medium">{o.number} <Pill tone={TONE[o.status as keyof typeof TONE] ?? "neutral"} className="ms-2">{statusLabel(o.status)}</Pill></div>
                <div className="text-xs text-muted-foreground">{f.money(o.totalMinor, o.currency)} · {f.dateOnly(o.createdAt)}</div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {o.path && <Button asChild variant="outline" size="sm" touch><a href={o.path}>{t("public.portal.orders.track")}</a></Button>}
                {o.path && (o.status === "fulfilled" || o.status === "paid") && <Button asChild variant="outline" size="sm" touch><a href={`/track/${o.path.split("/").pop()}`}>{t("public.portal.orders.shipment")}</a></Button>}
                {token && (o.status === "fulfilled" || o.status === "paid") && <CustomerReturns compact infoUrl={`/api/p/portal/${token}/returns?order_id=${encodeURIComponent(o.id)}`} postUrl={`/api/p/portal/${token}/returns`} extraBody={{ order_id: o.id }} />}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
