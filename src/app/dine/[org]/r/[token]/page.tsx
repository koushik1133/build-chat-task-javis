import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { getLayoutI18n } from "@/lib/i18n/document";
import { getContext } from "@/lib/restaurant/db";
import { publicReservation } from "@/lib/restaurant/public";
import { resolveManageToken } from "@/lib/restaurant/reservations";
import { ManageReservation } from "./manage-reservation";

// Rendering mode: dynamic (link scoped).
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.dine.manage"), robots: { index: false, follow: false } };
}

export default async function ManagePage({ params }: { params: Promise<{ org: string; token: string }> }) {
  const { org: slug, token } = await params;
  const org = await resolveOrgBySlug(slug);
  const r = org ? await resolveManageToken(org.dataId, token).catch(() => null) : null;
  if (!org || !r) notFound();
  return <ManageReservation org={slug} token={token} initial={publicReservation(r, await getContext(org.dataId))} />;
}
