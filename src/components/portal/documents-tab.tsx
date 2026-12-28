"use client";

import { useEffect, useState } from "react";
import { FileSignature } from "lucide-react";
import { Pill } from "@/components/ui/pill";
import { Banner, SkeletonList } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { useT } from "@/components/i18n/provider";
import { PortalContractsSection } from "@/components/portal/contracts-section";
import type { PortalDocumentItem } from "@/lib/portal-rules";
import { humanize, usePortalFormat, useStatusLabel, useTOr } from "./portal-ui";

interface PortalDoc {
  id: string;
  title: string;
  kind: string;
  status: string;
  sent_at: string | null;
  completed_at: string | null;
  expires_at: string | null;
  pending_signers: string[];
}

const TONE = { sent: "info", viewed: "info", signed: "success", declined: "danger", expired: "warning" } as const;

/** Portal "Documents": pending signatures first, then signed. Signing itself happens through the emailed per-signer link. */
export function DocumentsTab({ token, signLinks = [] }: { token: string; signLinks?: PortalDocumentItem[] }) {
  const t = useT();
  const tOr = useTOr();
  const f = usePortalFormat();
  const statusLabel = useStatusLabel();
  const [docs, setDocs] = useState<PortalDoc[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    fetch(`/api/p/portal/${token}/documents`)
      .then(async (r) => {
        if (!r.ok) throw new Error("load_failed");
        return (await r.json()) as { documents: PortalDoc[] };
      })
      .then((d) => setDocs(d.documents))
      .catch(() => setError(true));
  }, [token]);

  if (error) return <Banner tone="error">{t("public.portal.documents.loadFailed")}</Banner>;
  if (!docs) return <SkeletonList count={2} itemClassName="h-28 rounded-xl" label={t("public.portal.documents.loading")} />;

  const pending = docs.filter((d) => d.status === "sent" || d.status === "viewed");
  const done = docs.filter((d) => d.status !== "sent" && d.status !== "viewed");
  const kindLabel = (kind: string) => (kind === "other" ? t("public.portal.documents.kind.generic") : tOr(`public.portal.documents.kind.${kind}`, humanize(kind)));

  const item = (d: PortalDoc) => {
    const signPath = signLinks.find((s) => s.id === d.id)?.signPath;
    const meta = [
      kindLabel(d.kind),
      d.status === "signed" && d.completed_at
        ? t("public.portal.documents.signedOn", { date: f.dateOnly(d.completed_at) })
        : d.sent_at ? t("public.portal.documents.sentOn", { date: f.dateOnly(d.sent_at) }) : null,
      d.pending_signers.length > 0 && d.status !== "signed" ? t("public.portal.documents.waitingOn", { names: f.list(d.pending_signers) }) : null,
    ].filter(Boolean).join(" · ");
    return (
      <li key={d.id} className="flex items-center justify-between gap-3 py-2 text-sm">
        <div className="min-w-0">
          <div className="truncate font-medium">{d.title}</div>
          <div className="text-xs text-muted-foreground">{meta}</div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {signPath && <Button asChild size="sm" touch><a href={signPath}>{t("public.portal.documents.signNow")}</a></Button>}
          <Pill tone={TONE[d.status as keyof typeof TONE] ?? "neutral"}>{statusLabel(d.status)}</Pill>
        </div>
      </li>
    );
  };

  return (
    <div className="space-y-5">
      <section aria-labelledby="portal-docs-pending" className="rounded-xl border border-border bg-card p-5">
        <h2 id="portal-docs-pending" className="mb-3 flex items-center gap-2 text-sm font-semibold"><FileSignature className="h-4 w-4 text-primary" aria-hidden /> {t("public.portal.documents.pendingTitle")}</h2>
        {pending.length === 0 ? <p className="text-sm text-muted-foreground">{t("public.portal.documents.pendingNone")}</p> : <ul className="divide-y divide-border/60">{pending.map(item)}</ul>}
      </section>
      <section aria-labelledby="portal-docs-done" className="rounded-xl border border-border bg-card p-5">
        <h2 id="portal-docs-done" className="mb-3 text-sm font-semibold">{t("public.portal.documents.doneTitle")}</h2>
        {done.length === 0 ? <p className="text-sm text-muted-foreground">{t("public.portal.documents.doneNone")}</p> : <ul className="divide-y divide-border/60">{done.map(item)}</ul>}
      </section>
      <PortalContractsSection token={token} />
    </div>
  );
}
