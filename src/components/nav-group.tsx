"use client";

import { useEffect, useId, useState } from "react";
import { ChevronDown } from "lucide-react";
import { NavLabel } from "@/components/i18n/nav-label";
import { NavLink } from "@/components/nav-link";
import { useT } from "@/components/i18n/provider";
import { navGroupLabel } from "@/lib/i18n/nav";
import type { AppNavItem } from "@/lib/app-nav";
import { cn } from "@/lib/utils";

export function NavLinks({ items, activeHref, onNavigate, label }: { items: AppNavItem[]; activeHref: string | null; onNavigate?: () => void; label?: string }) {
  return (
    <nav className="space-y-0.5 px-2" aria-label={label}>
      {items.map(({ href, label: text, icon: Icon }) => {
        const active = href === activeHref;
        return (
          <NavLink
            key={href}
            href={href}
            onClick={onNavigate}
            title={text}
            aria-current={active ? "page" : undefined}
            className={cn(
              "nav-item group relative flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors duration-150 lg:py-2",
              active ? "nav-item-active bg-primary/10 text-primary" : "text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
            )}
          >
            <span
              className={cn("absolute start-0 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-primary transition-opacity duration-150", active ? "opacity-100" : "opacity-0 group-hover:opacity-40")}
              aria-hidden
            />
            <Icon className={cn("h-[18px] w-[18px] shrink-0", active ? "text-primary" : "text-muted-foreground group-hover:text-foreground")} />
            <span className="truncate"><NavLabel href={href} fallback={text} /></span>
          </NavLink>
        );
      })}
    </nav>
  );
}

const STORE_KEY = "kh_nav_open_v1";

function readStored(title: string): boolean | null {
  try {
    const all = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, unknown>;
    return typeof all[title] === "boolean" ? all[title] : null;
  } catch {
    return null;
  }
}

function writeStored(title: string, open: boolean) {
  try {
    const all = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as Record<string, unknown>;
    localStorage.setItem(STORE_KEY, JSON.stringify({ ...all, [title]: open }));
  } catch {
    // storage blocked: the group still works, it just is not remembered
  }
}

/** A sidebar group that folds. The group holding the current page always opens. */
export function NavGroup({ title, items, activeHref, onNavigate, defaultOpen = false }: { title: string; items: AppNavItem[]; activeHref: string | null; onNavigate?: () => void; defaultOpen?: boolean }) {
  const hasActive = items.some((i) => i.href === activeHref);
  const [open, setOpen] = useState(defaultOpen || hasActive);
  const id = useId();
  const label = navGroupLabel(title, useT());

  useEffect(() => {
    const stored = readStored(title);
    if (stored !== null) setOpen(stored || hasActive);
    else if (hasActive) setOpen(true);
    // Re-run when navigation enters this group, not when the reader folds it.
  }, [title, hasActive]);

  return (
    <div className="border-t border-border py-1">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          writeStored(title, !open);
          setOpen(!open);
        }}
        className="flex min-h-10 w-full items-center justify-between px-5 text-start text-[11px] font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring lg:min-h-9"
      >
        {label}
        <ChevronDown className={cn("h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none", !open && "-rotate-90 rtl:rotate-90")} aria-hidden />
      </button>
      <div id={id} hidden={!open}>
        <NavLinks items={items} activeHref={activeHref} onNavigate={onNavigate} label={label} />
      </div>
    </div>
  );
}
