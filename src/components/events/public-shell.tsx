import { Lock } from "lucide-react";
import { brandingToCssVars, type Branding } from "@/lib/branding";
import { PublicBrandHeader } from "@/components/branding/public-brand-header";

/** Branded frame for the public events surfaces (/events, /tickets, /checkin). Server component, no client JS. */
export function EventsPublicShell({ branding, subtitle, wide = false, children }: { branding: Branding; subtitle: string; wide?: boolean; children: React.ReactNode }) {
  const vars = brandingToCssVars(branding) as React.CSSProperties;
  return (
    <div style={vars} className="flex min-h-dvh flex-col bg-background text-foreground">
      {branding.favicon_url && <link rel="icon" href={branding.favicon_url} />}
      <PublicBrandHeader branding={branding} subtitle={subtitle} wide={wide} />
      <main id="main" className="flex-1">
        {children}
      </main>
      <footer className="border-t border-border">
        <div className={`mx-auto flex w-full flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-4 text-xs text-muted-foreground sm:px-6 ${wide ? "max-w-5xl" : "max-w-3xl"}`}>
          <p className="inline-flex items-center gap-1.5">
            <Lock className="h-3.5 w-3.5" aria-hidden /> Secure checkout
          </p>
          <p className="min-w-0 break-words">{branding.brand_name}</p>
        </div>
      </footer>
    </div>
  );
}
