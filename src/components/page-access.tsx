"use client";

import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/feedback";
import { NavLink } from "@/components/nav-link";
import { NAV_AREA_BY_HREF } from "@/lib/app-nav";
import { useShell } from "@/lib/nav/use-shell";

/**
 * A page the signed-in role may not open says so, instead of showing "forbidden" or loading for ever.
 * The routes behind each page do the real checking; this only reads the same answer the menu already uses.
 */
export function PageAccess({ pathname, children }: { pathname: string; children: React.ReactNode }) {
  const { menu } = useShell();
  const href = Object.keys(NAV_AREA_BY_HREF)
    .filter((h) => pathname === h || pathname.startsWith(`${h}/`))
    .sort((a, b) => b.length - a.length)[0];
  if (!href || menu?.can[NAV_AREA_BY_HREF[href]] !== false) return <>{children}</>;
  return (
    <div className="h-full overflow-y-auto px-4 py-8 sm:px-6">
      <Empty
        className="mx-auto max-w-lg"
        icon={<Lock className="h-5 w-5" />}
        title="Your role cannot open this page"
        text="Ask the workspace owner or an admin if you need it. They can change what each role sees under Settings, then Team."
        action={
          <Button asChild variant="outline" touch>
            <NavLink href="/home">Back to Home</NavLink>
          </Button>
        }
      />
    </div>
  );
}
