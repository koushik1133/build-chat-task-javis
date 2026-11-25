"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { useT } from "@/components/i18n/provider";
import { LearningTab } from "@/components/portal/learning-tab";

/** Portal "My courses": enrolled courses and courses included in the contact's membership. */
export default function PortalCoursesPage() {
  const { token } = useParams<{ token: string }>();
  const t = useT();
  return (
    <div className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:py-12">
      <Link href={`/p/c/${encodeURIComponent(token)}`} className="inline-flex min-h-11 items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0">
        <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden /> {t("public.portal.learning.back")}
      </Link>
      <h1 className="text-balance text-2xl font-semibold tracking-tight">{t("public.portal.learning.title")}</h1>
      <LearningTab token={token} />
    </div>
  );
}
