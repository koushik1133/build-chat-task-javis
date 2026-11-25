import type { Metadata } from "next";
import { BadgeCheck, ShieldAlert } from "lucide-react";
import { verifyCertificate } from "@/lib/learning/certificates";

// Rendering mode: dynamic — a revoked certificate must show as revoked immediately.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ code: string }> };

export const metadata: Metadata = { title: "Certificate verification", robots: { index: false, follow: false } };

export default async function VerifyCertificatePage({ params }: Props) {
  const { code } = await params;
  const v = await verifyCertificate(code).catch(() => null);
  const date = v ? new Intl.DateTimeFormat("en", { dateStyle: "long" }).format(new Date(v.issued_at)) : null;
  return (
    <div className="mx-auto max-w-xl px-4 py-12 sm:py-16">
      <h1 className="text-balance text-2xl font-semibold tracking-tight">Certificate verification</h1>
      {!v ? (
        <div className="mt-6 flex gap-3 rounded-xl border border-border bg-card p-5" role="status">
          <ShieldAlert className="h-6 w-6 shrink-0 text-destructive" aria-hidden />
          <div>
            <p className="font-medium">No certificate matches this code.</p>
            <p className="mt-1 text-sm text-muted-foreground">Check the code on the certificate (12 characters) and try the link again.</p>
          </div>
        </div>
      ) : (
        <div className="mt-6 rounded-xl border border-border bg-card p-5" role="status">
          <p className={`flex items-center gap-2 font-medium ${v.valid ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>
            {v.valid ? <BadgeCheck className="h-6 w-6" aria-hidden /> : <ShieldAlert className="h-6 w-6" aria-hidden />}
            {v.valid ? "Valid certificate" : "This certificate has been revoked"}
          </p>
          <dl className="mt-4 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Awarded to</dt><dd className="font-medium">{v.learner_name}</dd>
            <dt className="text-muted-foreground">Course</dt><dd>{v.course_title}</dd>
            {v.issuer && <><dt className="text-muted-foreground">Issued by</dt><dd>{v.issuer}</dd></>}
            <dt className="text-muted-foreground">Issued on</dt><dd>{date}</dd>
            <dt className="text-muted-foreground">Number</dt><dd className="tabular-nums">{v.number}</dd>
          </dl>
        </div>
      )}
    </div>
  );
}
