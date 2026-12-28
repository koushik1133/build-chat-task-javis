"use client";

import { usePathname } from "next/navigation";
import { Pin } from "lucide-react";
import { cn } from "@/lib/utils";
import { NavLink } from "@/components/nav-link";
import { useShell } from "@/lib/nav/use-shell";

/** Sidebar "Pinned" group: the member's favourites. Renders nothing when there are none. */
export function PinnedNav({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const items = useShell().favorites.slice(0, 8);

  if (items.length === 0) return null;
  return (
    <div>
      <div className="mx-3 my-2.5 border-t border-border" />
      <div className="mb-1 px-3">
        <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">Pinned</span>
      </div>
      <nav className="space-y-0.5 px-2" aria-label="Pinned">
        {items.map((f) => {
          const path = f.href.split(/[?#]/)[0];
          const active = pathname === path;
          return (
            <NavLink
              key={f.id}
              href={f.href}
              onClick={onNavigate}
              title={f.label}
              className={cn(
                "flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors",
                active ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
              )}
            >
              <Pin className="h-[18px] w-[18px] shrink-0" aria-hidden />
              <span className="truncate">{f.label}</span>
            </NavLink>
          );
        })}
      </nav>
    </div>
  );
}
