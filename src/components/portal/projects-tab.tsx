"use client";

import { CheckCircle2, Circle, Kanban } from "lucide-react";
import { Pill } from "@/components/ui/pill";
import { useT } from "@/components/i18n/provider";
import type { PortalData } from "@/lib/portal";
import { EmptyNote, ProgressBar, Section, usePortalFormat, useStatusLabel } from "./portal-ui";

/** Projects (progress + milestones) and legacy production cards. */
export function ProjectsTab({ data }: { data: PortalData }) {
  const t = useT();
  const f = usePortalFormat();
  const statusLabel = useStatusLabel();
  return (
    <div className="space-y-4">
      {data.projects.length === 0 && data.cards.length === 0 && (
        <Section icon={Kanban} title={t("public.portal.projects.title")} id="prj-empty"><EmptyNote text={t("public.portal.projects.none")} /></Section>
      )}
      {data.projects.map((p) => (
        <Section key={p.id} icon={Kanban} title={p.name} id={`prj-${p.id}`} aside={<Pill>{statusLabel(p.status)}</Pill>}>
          <ProgressBar percent={p.percent} label={t("public.portal.projects.progress", { name: p.name })} />
          <p className="mt-1.5 text-xs text-muted-foreground">
            {t("public.portal.projects.percentComplete", { percent: f.percent(p.percent) })}
            {p.dueOn ? ` · ${t("public.portal.projects.due", { date: f.dateOnly(p.dueOn) })}` : ""}
          </p>
          {p.milestones.length > 0 && (
            <ul className="mt-3 space-y-1.5" aria-label={t("public.portal.projects.milestones", { name: p.name })}>
              {p.milestones.map((m, i) => (
                <li key={`${m.name}-${i}`} className="flex items-center gap-2 text-sm">
                  {m.done
                    ? <CheckCircle2 className="h-4 w-4 text-emerald-600" aria-label={t("public.portal.projects.milestoneDone")} />
                    : <Circle className="h-4 w-4 text-muted-foreground" aria-label={t("public.portal.projects.milestoneOpen")} />}
                  <span className={m.done ? "text-muted-foreground line-through" : ""}>{m.name}</span>
                  {m.dueOn && <span className="ms-auto text-xs text-muted-foreground">{f.dateOnly(m.dueOn)}</span>}
                </li>
              ))}
            </ul>
          )}
        </Section>
      ))}
      {data.cards.length > 0 && (
        <Section icon={Kanban} title={t("public.portal.projects.workInProgress")} id="prj-cards">
          <ul className="divide-y divide-border/60">
            {data.cards.map((c) => (
              <li key={c.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="font-medium">{c.title}</span>
                <span className="text-xs text-muted-foreground">
                  {statusLabel(c.status)}
                  {c.dueDate ? ` · ${t("public.portal.projects.due", { date: f.dateOnly(c.dueDate) })}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
