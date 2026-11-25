import type { Metadata } from "next";
import { BadgeCheck, ShieldAlert } from "lucide-react";
import { getLayoutI18n } from "@/lib/i18n/document";
import { verifyCertificate } from "@/lib/learning/certificates";

// Rendering mode: dynamic — a revoked certificate must show as revoked immediately.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ code: string }> };

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.learn.verify.title"), robots: { index: false, follow: false } };
}

export default async function VerifyCertificatePage({ params }: Props) {
  const { code } = await params;
  const v = await verifyCertificate(code).catch(() => null);
  const { t, fmt } = await getLayoutI18n();
  const date = v ? fmt.date(v.issued_at, { dateStyle: "long" }) : null;
  return (
    <div className="mx-auto max-w-xl px-4 py-12 sm:py-16">
      <h1 className="text-balance text-2xl font-semibold tracking-tight">{t("public.learn.verify.title")}</h1>
      {!v ? (
        <div className="mt-6 flex gap-3 rounded-xl border border-border bg-card p-5" role="status">
          <ShieldAlert className="h-6 w-6 shrink-0 text-destructive" aria-hidden />
          <div>
            <p className="font-medium">{t("public.learn.verify.noMatch")}</p>
            <p className="mt-1 text-sm text-muted-foreground">{t("public.learn.verify.noMatchHint")}</p>
          </div>
        </div>
      ) : (
        <div className="mt-6 rounded-xl border border-border bg-card p-5" role="status">
          <p className={`flex items-center gap-2 font-medium ${v.valid ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>
            {v.valid ? <BadgeCheck className="h-6 w-6" aria-hidden /> : <ShieldAlert className="h-6 w-6" aria-hidden />}
            {v.valid ? t("public.learn.verify.valid") : t("public.learn.verify.revoked")}
          </p>
          <dl className="mt-4 grid grid-cols-[8rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted-foreground">{t("public.learn.verify.awardedTo")}</dt><dd className="font-medium">{v.learner_name}</dd>
            <dt className="text-muted-foreground">{t("public.learn.course")}</dt><dd>{v.course_title}</dd>
            {v.issuer && <><dt className="text-muted-foreground">{t("public.learn.verify.issuedBy")}</dt><dd>{v.issuer}</dd></>}
            <dt className="text-muted-foreground">{t("public.learn.verify.issuedOn")}</dt><dd>{date}</dd>
            <dt className="text-muted-foreground">{t("public.learn.verify.number")}</dt><dd className="tabular-nums">{v.number}</dd>
          </dl>
        </div>
      )}
    </div>
  );
}
