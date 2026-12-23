"use client";

import { CalendarClock, FileText, Receipt } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/ui/pill";
import { useT } from "@/components/i18n/provider";
import type { PortalData } from "@/lib/portal";
import { EmptyNote, Section, usePortalFormat, useStatusLabel } from "./portal-ui";
import { shownStatus } from "@/lib/money/credits";

const TONE = { paid: "success", overdue: "danger", partial: "warning", partially_paid: "warning", sent: "info" } as const;

/** Invoices with pay links, statement PDF and quotes. */
export function InvoicesTab({ data, token }: { data: PortalData; token: string }) {
  const t = useT();
  const f = usePortalFormat();
  const statusLabel = useStatusLabel();
  return (
    <div className="space-y-4">
      {(data.classFees?.length ?? 0) > 0 && (
        <Section icon={CalendarClock} title={t("public.portal.fees.title")} id="class-fees">
          <ul className="divide-y divide-border/60 text-sm">
            {data.classFees.map((c) => (
              <li key={c.id} className="py-2">
                <bdi className="block font-medium">{c.class_name}</bdi>
                <span className="text-xs text-muted-foreground">
                  {[t(c.frequency === "weekly" ? "public.portal.fees.weekly" : "public.portal.fees.monthly", { amount: f.money(c.amount_minor, c.currency) }), c.next_due ? t("public.portal.fees.nextBill", { date: f.dateOnly(c.next_due) }) : null].filter(Boolean).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Section icon={Receipt} title={t("public.portal.invoices.title")} id="inv-list">
        {data.statement.balances.length > 0 && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/30 px-3 py-2 text-sm">
            <span>
              {t("public.portal.invoices.balance")} <span className="font-semibold tabular-nums">{data.statement.balances.map((b) => f.money(b.closing_minor, b.currency)).join(" · ")}</span>
            </span>
            <Button asChild variant="outline" size="sm" touch>
              <a href={`/api/p/portal/${token}/statement?format=pdf`} target="_blank" rel="noopener">
                {t("public.portal.invoices.statementPdf")}<span className="sr-only">{t("public.portal.opensInNewTab")}</span>
              </a>
            </Button>
          </div>
        )}
        {data.invoices.length === 0 ? (
          <EmptyNote text={t("public.portal.invoices.none")} />
        ) : (
          <ul className="divide-y divide-border/60">
            {data.invoices.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
                <div className="min-w-0">
                  <div className="font-medium">
                    {i.number} <Pill tone={TONE[i.status as keyof typeof TONE] ?? "neutral"} className="ms-2">{statusLabel(shownStatus({ status: i.status, paid_minor: i.paidMinor, credited_minor: i.creditedMinor }))}</Pill>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {[
                      f.money(i.totalMinor, i.currency),
                      i.paidMinor > 0 ? t("public.portal.invoices.paidAmount", { amount: f.money(i.paidMinor, i.currency) }) : null,
                      i.creditedMinor > 0 ? t("public.invoice.credited", { amount: f.money(i.creditedMinor, i.currency) }) : null,
                      i.dueAt ? t("public.portal.invoices.due", { date: f.dateOnly(i.dueAt) }) : null,
                    ].filter(Boolean).join(" · ")}
                  </div>
                </div>
                {i.path && (
                  <Button asChild variant={i.payable ? "default" : "outline"} size="sm" touch>
                    <a href={i.path}>{i.payable ? t("public.portal.invoices.pay", { amount: f.money(i.outstandingMinor, i.currency) }) : t("public.portal.view")}</a>
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section icon={FileText} title={t("public.portal.invoices.quotesTitle")} id="inv-quotes">
        {data.quotes.length === 0 ? (
          <EmptyNote text={t("public.portal.invoices.noQuotes")} />
        ) : (
          <ul className="divide-y divide-border/60">
            {data.quotes.map((q) => (
              <li key={q.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div>
                  <div className="font-medium">{q.number} <Pill className="ms-2">{statusLabel(q.status)}</Pill></div>
                  <div className="text-xs text-muted-foreground">
                    {f.money(q.totalMinor, q.currency)}
                    {q.validUntil ? ` · ${t("public.portal.invoices.validUntil", { date: f.dateOnly(q.validUntil) })}` : ""}
                  </div>
                </div>
                {q.path && <Button asChild variant="outline" size="sm" touch><a href={q.path}>{t("public.portal.view")}</a></Button>}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
