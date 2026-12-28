"use client";

import { useEffect, useState } from "react";
import { Download, Paperclip } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner, SkeletonList } from "@/components/ui/feedback";
import { useT } from "@/components/i18n/provider";
import type { AttachmentDTO } from "@/lib/attachments/types";
import { humanize, usePortalFormat, useTOr } from "./portal-ui";

/** Portal "Files": attachments your provider marked visible to you, across quotes, invoices, tickets, documents… */
export function FilesTab({ token }: { token: string }) {
  const t = useT();
  const tOr = useTOr();
  const f = usePortalFormat();
  const [files, setFiles] = useState<AttachmentDTO[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    fetch(`/api/p/portal/${token}/attachments`)
      .then(async (r) => {
        if (!r.ok) throw new Error("load_failed");
        return (await r.json()) as { attachments: AttachmentDTO[] };
      })
      .then((d) => setFiles(d.attachments))
      .catch(() => setError(true));
  }, [token]);

  /** Locale-formatted file size (B / kB / MB). */
  const size = (n: number) =>
    n < 1024
      ? f.number(n, { style: "unit", unit: "byte", unitDisplay: "short" })
      : n < 1024 * 1024
        ? f.number(n / 1024, { style: "unit", unit: "kilobyte", unitDisplay: "short", maximumFractionDigits: 1 })
        : f.number(n / (1024 * 1024), { style: "unit", unit: "megabyte", unitDisplay: "short", maximumFractionDigits: 1 });

  if (error) return <Banner tone="error">{t("public.portal.files.loadFailed")}</Banner>;
  if (!files) return <SkeletonList count={1} itemClassName="h-40 rounded-xl" label={t("public.portal.files.loading")} />;

  return (
    <section aria-labelledby="portal-files-heading" className="rounded-xl border border-border bg-card p-5">
      <h2 id="portal-files-heading" className="mb-3 flex items-center gap-2 text-sm font-semibold"><Paperclip className="h-4 w-4 text-primary" aria-hidden /> {t("public.portal.files.title")}</h2>
      {files.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("public.portal.files.none")}</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {files.map((file) => (
            <li key={file.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <div className="truncate font-medium" title={file.file_name}><bdi>{file.file_name}</bdi></div>
                <div className="text-xs text-muted-foreground">
                  {tOr(`public.portal.files.source.${file.entity_kind}`, humanize(file.entity_kind))} · {size(file.size_bytes)} · {f.dateOnly(file.created_at)}
                </div>
              </div>
              <Button asChild variant="outline" size="sm" touch>
                <a href={`/api/p/portal/${token}/attachments?id=${encodeURIComponent(file.id)}`} target="_blank" rel="noopener" aria-label={t("public.portal.files.downloadName", { name: file.file_name })}>
                  <Download className="h-3.5 w-3.5" aria-hidden /> {t("public.portal.files.download")}
                </a>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
