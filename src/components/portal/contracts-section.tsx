"use client";

import { useEffect, useState } from "react";
import { ScrollText } from "lucide-react";
import { Pill } from "@/components/ui/pill";

interface PortalContract {
  id: string;
  number: string;
  title: string;
  type: string;
  status: "signed" | "active" | "renewed" | "expired" | "terminated";
  start_date: string | null;
  end_date: string | null;
  auto_renew: boolean;
  notice_deadline: string | null;
  signed_at: string | null;
  signed_pdf_hash: string | null;
  signed_file_id: string | null;
}

const TONE = { signed: "info", active: "success", renewed: "success", expired: "neutral", terminated: "danger" } as const;
const day = (d: string | null) => (d ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`)) : "");

/** Portal: the customer's signed / active contracts with a download of the signed copy. Renders nothing when there are none. */
export function PortalContractsSection({ token }: { token: string }) {
  const [rows, setRows] = useState<PortalContract[] | null>(null);
  useEffect(() => {
    fetch(`/api/p/portal/${token}/contracts`)
      .then((r) => (r.ok ? (r.json() as Promise<{ contracts: PortalContract[] }>) : { contracts: [] }))
      .then((d) => setRows(d.contracts))
      .catch(() => setRows([]));
  }, [token]);
  if (!rows || rows.length === 0) return null;
  return (
    <section aria-labelledby="portal-contracts" className="rounded-xl border border-border bg-card p-5">
      <h2 id="portal-contracts" className="mb-3 flex items-center gap-2 text-sm font-semibold"><ScrollText className="h-4 w-4 text-primary" aria-hidden /> Your contracts</h2>
      <ul className="divide-y divide-border/60">
        {rows.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
            <div className="min-w-0">
              <div className="truncate font-medium">{c.title}</div>
              <div className="text-xs text-muted-foreground">
                {c.number} · {c.type}
                {c.start_date || c.end_date ? ` · ${day(c.start_date)} – ${c.end_date ? day(c.end_date) : "ongoing"}` : ""}
                {c.auto_renew && c.notice_deadline ? ` · renews unless notice by ${day(c.notice_deadline)}` : ""}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {c.signed_file_id && (
                <a className="inline-flex min-h-11 items-center text-sm font-medium text-primary underline-offset-4 hover:underline sm:min-h-0" href={`/api/p/portal/${token}/attachments?id=${encodeURIComponent(c.signed_file_id)}`} title={c.signed_pdf_hash ? `SHA-256 ${c.signed_pdf_hash}` : undefined}>
                  Signed copy
                </a>
              )}
              <Pill tone={TONE[c.status]} className="capitalize">{c.status}</Pill>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
