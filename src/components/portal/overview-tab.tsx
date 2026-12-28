"use client";

import { CalendarDays, CheckCircle2, ChevronRight, FileSignature, FileText, Kanban, MessageSquare, Receipt } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Pill } from "@/components/ui/pill";
import { useT, useTn } from "@/components/i18n/provider";
import type { PortalData } from "@/lib/portal";
import { EmptyNote, ProgressBar, Section, usePortalFormat } from "./portal-ui";
import type { PortalTabId } from "./portal-tabs";

interface Todo {
  id: string;
  t: PortalTabId;
  text: string;
  detail?: string;
  icon: LucideIcon;
  tone: "danger" | "warning" | "info";
}

/** Portal home: what you owe, what is next, and what is waiting on you. */
export function OverviewTab({ data, go }: { data: PortalData; go: (t: PortalTabId) => void }) {
  const t = useT();
  const tn = useTn();
  const f = usePortalFormat();
  const next = data.upcomingBookings[0] ?? null;
  const project = data.projects.find((p) => p.status === "active") ?? data.projects[0] ?? null;
  const owed = data.balances.filter((b) => b.closing_minor > 0);
  const unpaid = data.invoices.filter((i) => i.payable);
  const overdue = unpaid.filter((i) => i.dueAt && new Date(i.dueAt).getTime() < Date.now());
  const nextDue = [...unpaid].filter((i) => i.dueAt).sort((a, b) => new Date(a.dueAt ?? 0).getTime() - new Date(b.dueAt ?? 0).getTime())[0];
  const sentQuotes = data.quotes.filter((q) => q.status === "sent");

  const todos: Todo[] = [];
  if (overdue.length > 0) todos.push({ id: "overdue", t: "invoices", text: tn("public.portal.overview.overdueInvoices", overdue.length), detail: t("public.portal.overview.paySoon"), icon: Receipt, tone: "danger" });
  if (unpaid.length > overdue.length) todos.push({ id: "unpaid", t: "invoices", text: tn("public.portal.overview.invoicesToPay", unpaid.length - overdue.length), icon: Receipt, tone: "warning" });
  if (data.documents.length > 0) todos.push({ id: "documents", t: "documents", text: tn("public.portal.overview.documentsToSign", data.documents.length), icon: FileSignature, tone: "warning" });
  if (sentQuotes.length > 0) todos.push({ id: "quotes", t: "invoices", text: tn("public.portal.overview.quotesWaiting", sentQuotes.length), icon: FileText, tone: "info" });
  if (data.unreadMessages > 0) todos.push({ id: "messages", t: "messages", text: tn("public.portal.overview.unreadMessages", data.unreadMessages), icon: MessageSquare, tone: "info" });

  const projectMeta = project
    ? [
        t("public.portal.projects.percentComplete", { percent: f.percent(project.percent) }),
        project.nextMilestone ? t("public.portal.overview.nextMilestone", { name: project.nextMilestone.name }) : null,
        project.dueOn ? t("public.portal.projects.due", { date: f.dateOnly(project.dueOn) }) : null,
      ].filter(Boolean).join(" · ")
    : "";

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Section icon={Receipt} title={t("public.portal.overview.owedTitle")} id="ov-balance">
          {owed.length === 0 ? (
            <p className="flex items-center gap-2 text-sm">
              <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden /> {t("public.portal.overview.allPaid")}
            </p>
          ) : (
            <>
              <p className="text-2xl font-semibold tabular-nums [overflow-wrap:anywhere]">{owed.map((b) => f.money(b.closing_minor, b.currency)).join(" · ")}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {tn("public.portal.overview.openInvoices", unpaid.length)}
                {nextDue?.dueAt ? ` · ${t("public.portal.overview.nextDue", { date: f.dateOnly(nextDue.dueAt) })}` : ""}
              </p>
              <Button className="mt-3" size="sm" touch onClick={() => go("invoices")}>{t("public.portal.overview.reviewAndPay")}</Button>
            </>
          )}
        </Section>

        <Section icon={CalendarDays} title={t("public.portal.overview.nextTitle")} id="ov-booking">
          {next ? (
            <>
              <p className="font-medium">{next.typeName ?? t("public.portal.appointment")}</p>
              <p className="text-sm text-muted-foreground">{f.whenIn(next.startsAt, data.timezone)}</p>
              <p className="text-xs text-muted-foreground">{t("public.portal.timesShownIn", { timezone: data.timezone })}</p>
              <Button className="mt-3" size="sm" variant="outline" touch onClick={() => go("bookings")}>{t("public.portal.overview.rescheduleOrCancel")}</Button>
            </>
          ) : (
            <>
              <EmptyNote text={t("public.portal.overview.nothingBooked")} />
              {data.bookPath && <Button asChild className="mt-3" size="sm" touch><a href={data.bookPath}>{t("public.portal.bookATime")}</a></Button>}
            </>
          )}
        </Section>
      </div>

      <Section icon={FileSignature} title={t("public.portal.overview.waitingTitle")} id="ov-open">
        {todos.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden /> {t("public.portal.overview.nothingNeeded")}
          </p>
        ) : (
          <ul className="-mx-2 space-y-0.5">
            {todos.map((o) => (
              <li key={o.id}>
                <button type="button" onClick={() => go(o.t)} className="flex min-h-11 w-full items-center gap-3 rounded-md px-2 text-start text-sm hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-10">
                  <o.icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{o.text}</span>
                    {o.detail && <span className="block text-xs text-muted-foreground">{o.detail}</span>}
                  </span>
                  <Pill tone={o.tone}>{t(o.tone === "danger" ? "public.portal.overview.pillOverdue" : o.tone === "warning" ? "public.portal.overview.pillAction" : "public.portal.overview.pillReply")}</Pill>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground rtl:-scale-x-100" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {project && (
        <Section icon={Kanban} title={t("public.portal.overview.activeProject")} id="ov-project" aside={<Button size="sm" variant="ghost" touch onClick={() => go("projects")}>{t("public.common.details")}</Button>}>
          <div className="space-y-2">
            <p className="font-medium">{project.name}</p>
            <ProgressBar percent={project.percent} label={t("public.portal.projects.progress", { name: project.name })} />
            <p className="text-xs text-muted-foreground">{projectMeta}</p>
          </div>
        </Section>
      )}
    </div>
  );
}
