import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { requireScope, ScopeError } from "@/lib/auth/scope";
import { settingsFor } from "@/lib/settings-overview";

export const metadata = { title: "Settings" };
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  let scope;
  try {
    scope = await requireScope({});
  } catch (err) {
    if (!(err instanceof ScopeError)) throw err;
    return (
      <PageContainer title="Settings">
        <p role="alert" className="rounded-xl border border-border bg-card p-6 text-sm">
          {err.code === "UNAVAILABLE" ? "Settings could not be loaded. Try again in a moment." : "Sign in again to open Settings."}
        </p>
      </PageContainer>
    );
  }
  const admin = scope.can("settings");
  return (
    <PageContainer title="Settings" description={admin ? "Set up how your business runs." : "Your own settings. The workspace owner or an admin looks after the rest."}>
      <div className="space-y-8">
        {settingsFor((area) => scope.can(area)).map((group) => (
          <section key={group.title} aria-label={group.title}>
            <h2 className="mb-2 text-sm font-semibold">{group.title}</h2>
            <ul className="divide-y divide-border rounded-xl border border-border bg-card">
              {group.links.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="flex min-h-11 items-center gap-3 px-4 py-3 hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{l.label}</span>
                      <span className="block text-xs text-muted-foreground">{l.text}</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </PageContainer>
  );
}
