import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";
import { DEFAULT_BRANDING, getCustomerBranding } from "@/lib/branding";
import { publicForm } from "@/lib/forms/http";
import { getLayoutI18n } from "@/lib/i18n/document";
import { PublicFormClient } from "./form-client";

// Rendering mode: dynamic. A form can be unpublished at any moment.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ org: string; slug: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const load = cache((org: string, slug: string) => publicForm({ org, slug }).catch(() => null));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { org, slug } = await params;
  const data = await load(org, slug);
  const { t } = await getLayoutI18n(data?.org.dataId);
  return { title: data ? `${data.form.definition.title} | ${data.org.name}` : t("public.forms.notFoundTitle"), robots: { index: false } };
}

export default async function PublicFormPage({ params, searchParams }: Props) {
  const [{ org, slug }, search] = await Promise.all([params, searchParams]);
  const data = await load(org, slug);
  if (!data) notFound();
  const embedded = search.embed === "1";
  const branding = embedded ? null : await getCustomerBranding(data.org.dataId).catch(() => DEFAULT_BRANDING);
  const { form } = data;
  return (
    <>
      {branding && <PublicBrandHeader branding={branding} />}
      <main className={embedded ? "w-full p-4" : "mx-auto w-full max-w-2xl px-4 py-8 sm:px-6"}>
        <h1 className="text-2xl font-semibold tracking-tight" dir="auto">{form.definition.title}</h1>
        {form.definition.intro && <p className="mt-2 whitespace-pre-line text-sm text-muted-foreground" dir="auto">{form.definition.intro}</p>}
        <PublicFormClient org={data.org.slug} slug={form.slug} definition={form.definition} turnstileSiteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? ""} />
      </main>
    </>
  );
}
