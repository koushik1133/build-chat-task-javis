import { notFound } from "next/navigation";
import { HandHeart, Lock } from "lucide-react";
import { brandingToCssVars, getBranding } from "@/lib/branding";
import { resolveOrgBySlug } from "@/lib/memberships/plans";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";

/** Public giving pages: no app shell, no auth — branded per org (resolved from /give/<org-slug>). */
export default async function GiveLayout({ children, params }: { children: React.ReactNode; params: Promise<{ org: string }> }) {
  const { org: slug } = await params;
  const org = await resolveOrgBySlug(slug);
  if (!org) notFound();
  const branding = await getBranding(org.dataId);
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  return (
    <div style={vars} className="flex min-h-dvh flex-col bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <PublicBrandHeader branding={branding} subtitle="Give" wide />
      <main id="main" className="flex-1">
        {children}
      </main>
      <footer className="border-t border-border">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 text-xs text-muted-foreground sm:px-6">
          <p className="inline-flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5" aria-hidden /> Secure giving
          </p>
          <p className="inline-flex min-w-0 items-center gap-1.5 break-words">
            <HandHeart className="h-3.5 w-3.5" aria-hidden /> {branding.brand_name}
          </p>
        </div>
      </footer>
    </div>
  );
}
