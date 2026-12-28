import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { getLayoutI18n } from "@/lib/i18n/document";
import { resolveTableToken } from "@/lib/restaurant/guest";
import { TableOrder } from "./table-order";

// Rendering mode: dynamic (table code).
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getLayoutI18n();
  return { title: t("public.dine.table.yourOrder"), robots: { index: false, follow: false } };
}

export default async function TablePage({ params }: { params: Promise<{ org: string; token: string }> }) {
  const { org: slug, token } = await params;
  const org = await resolveOrgBySlug(slug);
  const table = org ? await resolveTableToken(org.dataId, token).catch(() => null) : null;
  if (!table) notFound();
  return <TableOrder org={slug} token={token} table={table.name} />;
}
