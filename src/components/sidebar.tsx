"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  LogOut,
  Plus,
  Moon,
  Sun,
  Command,
  Plug,
  Sparkles,
  X,
  Building2,
  ChevronsUpDown,
} from "lucide-react";
import { cn, timeAgo } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { APP_NAV, APP_NAV_TOP, NAV_GROUPS } from "@/lib/app-nav";
import { buildMenu, YOUR_TOOLS_TITLE } from "@/lib/nav/menu";
import type { Area } from "@/lib/auth/roles";
import { channelHref, iconFor } from "@/lib/channels/registry";
import type { ChannelNavItem } from "@/lib/nav/channel-nav";
import { PinnedNav } from "@/components/pinned-nav";
import { useNavRefreshSignal } from "@/lib/nav/nav-refresh";
import { KERNELHUB_NAME, KERNELHUB_TAGLINE } from "@/lib/brand";
import { NavGroup, NavLinks } from "@/components/nav-group";
import { activeNavHref } from "@/lib/nav/active";
import { NavGroupLabel } from "@/components/i18n/nav-label";

type Chat = { id: string; title: string; updated_at: string };
/** What the menu needs to know about the caller: which areas they may open, and the workspace's business type. */
type MenuInfo = { can: Partial<Record<Area, boolean>>; businessType: string | null };
const SHOW_ALL_KEY = "kh_nav_all_v1";
type OrgOption = { id: string; name: string; slug: string; role: string; isOwner?: boolean };

type SidebarProps = {
  userEmail: string;
  mobileOpen?: boolean;
  onNavigate?: () => void;
  onClose?: () => void;
  /** Channels the user has connected, resolved server-side for the first paint. */
  initialChannels?: ChannelNavItem[];
};

export function Sidebar({
  userEmail,
  mobileOpen = false,
  onNavigate,
  onClose,
  initialChannels = [],
}: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [chats, setChats] = useState<Chat[]>([]);
  const [orgs, setOrgs] = useState<OrgOption[]>([]);
  const [activeOrgId, setActiveOrgId] = useState<string | null>(null);
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const isClientWorkspace = (o: OrgOption) => o.role === "owner" && o.isOwner === false;
  const ownWorkspaces = orgs.filter((o) => !isClientWorkspace(o));
  const clientWorkspaces = orgs.filter(isClientWorkspace);
  const [channels, setChannels] = useState<ChannelNavItem[]>(initialChannels);
  const [menuInfo, setMenuInfo] = useState<MenuInfo | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [dark, setDark] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const navSignal = useNavRefreshSignal();

  useEffect(() => {
    const stored = localStorage.getItem("theme");
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = stored === "dark" || (!stored && prefersDark);
    setDark(isDark);
    document.documentElement.classList.toggle("dark", isDark);
  }, []);

  function toggleTheme() {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("theme", next ? "dark" : "light");
  }

  useEffect(() => {
    fetch("/api/chats")
      .then((r) => r.json())
      .then((d) => setChats(d.chats ?? []))
      .catch(() => {});
  }, [pathname]);

  // Regrow the Channels group when an account is connected or disconnected.
  // Signal 0 is the initial render, already covered by `initialChannels`.
  useEffect(() => {
    if (navSignal === 0) return;
    let active = true;
    fetch("/api/nav/channels")
      .then((r) => r.json())
      .then((d) => {
        if (active) setChannels(Array.isArray(d?.channels) ? d.channels : []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [navSignal]);

  // Which links this role may open, and the business type that decides which tools lead the menu.
  // Reloaded on a workspace switch and when the business type is changed from Home.
  useEffect(() => {
    try {
      setShowAll(localStorage.getItem(SHOW_ALL_KEY) === "1");
    } catch {
      /* storage blocked: the menu just starts short */
    }
    let active = true;
    const load = () =>
      fetch("/api/nav/menu", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (active && d && typeof d.can === "object") setMenuInfo({ can: d.can ?? {}, businessType: typeof d.businessType === "string" ? d.businessType : null });
        })
        .catch(() => {});
    void load();
    window.addEventListener("kh:business-type", load);
    return () => {
      active = false;
      window.removeEventListener("kh:business-type", load);
    };
  }, [activeOrgId]);

  function toggleShowAll() {
    const next = !showAll;
    setShowAll(next);
    try {
      localStorage.setItem(SHOW_ALL_KEY, next ? "1" : "0");
    } catch {
      /* not remembered */
    }
  }

  // Workspace switcher: only rendered when the user belongs to more than one org.
  useEffect(() => {
    let active = true;
    fetch("/api/orgs")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!active || !d) return;
        setOrgs(Array.isArray(d.orgs) ? d.orgs : []);
        setActiveOrgId(typeof d.activeOrgId === "string" ? d.activeOrgId : null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function switchOrg(orgId: string) {
    if (!orgId || orgId === activeOrgId || switchingOrg) return;
    setSwitchingOrg(true);
    try {
      const res = await fetch("/api/orgs/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId }),
      });
      if (res.ok) {
        setActiveOrgId(orgId);
        router.refresh();
      }
    } catch {
      // keep the previous workspace selected
    } finally {
      setSwitchingOrg(false);
    }
  }

  async function handleSignOut() {
    if (signingOut) return;
    setSigningOut(true);

    const supabase = createClient();
    await supabase.auth.signOut().catch(() => {});
    await fetch("/api/auth/signout", { method: "POST" }).catch(() => {});

    // Full document navigation so Next's router cache can't re-show
    // signed-in pages on Back.
    window.location.replace("/login?signed_out=1");
  }

  function NavGroupHeading({ title }: { title: string }) {
    return (
      <>
        <div className="mx-3 my-2.5 border-t border-border" />
        <div className="px-3 mb-1">
          <span className="text-[10px] uppercase tracking-wider font-medium text-muted-foreground"><NavGroupLabel title={title} /></span>
        </div>
      </>
    );
  }

  const activeHref = activeNavHref(pathname, [...APP_NAV.map((i) => i.href), ...channels.map((c) => channelHref(c.id))]);
  const menu = buildMenu(NAV_GROUPS, {
    businessType: menuInfo?.businessType,
    showAll,
    can: menuInfo ? (area) => menuInfo.can[area] !== false : undefined,
    activeHref,
  });

  // Keep the current page in view: the list is longer than the screen.
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const id = requestAnimationFrame(() => {
      const list = scrollRef.current;
      const el = list?.querySelector<HTMLElement>('[aria-current="page"]');
      if (!list || !el) return;
      const a = list.getBoundingClientRect();
      const b = el.getBoundingClientRect();
      if (b.top < a.top + 8 || b.bottom > a.bottom - 8) list.scrollTop += b.top - a.top - a.height / 3;
    });
    return () => cancelAnimationFrame(id);
  }, [activeHref]);

  return (
    <aside
      className={cn(
        "fixed inset-y-0 start-0 z-50 flex h-[100dvh] w-[min(17.5rem,88vw)] flex-col border-e border-border bg-card shadow-xl transition-transform duration-200 ease-out lg:static lg:z-auto lg:w-60 lg:translate-x-0 lg:shadow-none",
        mobileOpen ? "translate-x-0" : "-translate-x-full rtl:translate-x-full lg:translate-x-0 rtl:lg:translate-x-0"
      )}
    >
      <div className="border-b border-border px-4 py-4">
        <div className="flex items-start justify-between gap-2">
          <Link href="/home" onClick={onNavigate} className="flex min-w-0 flex-1 items-start gap-2.5">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 ring-1 ring-primary/25 transition-transform duration-150 hover:scale-105">
              <Sparkles className="h-4 w-4 text-primary" />
            </div>
            <div className="min-w-0">
              <p className="text-sm font-semibold leading-tight tracking-tight">{KERNELHUB_NAME}</p>
              <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-muted-foreground">
                {KERNELHUB_TAGLINE}
              </p>
            </div>
          </Link>
          <button
            type="button"
            aria-label="Close sidebar"
            onClick={onClose}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none lg:hidden"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>

      {orgs.length > 1 && (
        <div className="border-b border-border px-3 py-2">
          <label className="relative flex min-h-11 items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus-within:ring-2 focus-within:ring-ring lg:min-h-0">
            <Building2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span className="sr-only">Workspace</span>
            <select
              value={activeOrgId ?? ""}
              disabled={switchingOrg}
              onChange={(e) => void switchOrg(e.target.value)}
              className="min-w-0 flex-1 appearance-none truncate rounded bg-transparent pe-5 text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60 [&>optgroup]:bg-card [&>option]:bg-card"
              aria-label="Switch workspace"
              aria-busy={switchingOrg || undefined}
            >
              {/* Agency mode: a workspace the user owns by membership but not by owner_user_id is a client workspace. */}
              {ownWorkspaces.length > 0 && clientWorkspaces.length > 0 ? (
                <optgroup label="Your workspaces">
                  {ownWorkspaces.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </optgroup>
              ) : (
                ownWorkspaces.map((o) => (
                  <option key={o.id} value={o.id}>{o.name}</option>
                ))
              )}
              {clientWorkspaces.length > 0 && (
                <optgroup label="Client workspaces">
                  {clientWorkspaces.map((o) => (
                    <option key={o.id} value={o.id}>{o.name}</option>
                  ))}
                </optgroup>
              )}
            </select>
            <ChevronsUpDown className="pointer-events-none absolute end-2.5 h-3.5 w-3.5 text-muted-foreground" aria-hidden />
          </label>
        </div>
      )}

      <div ref={scrollRef} className="scrollbar-thin flex-1 overflow-y-auto overflow-x-hidden py-2">
        <NavLinks items={APP_NAV_TOP} activeHref={activeHref} onNavigate={onNavigate} label="Main" />
        <PinnedNav onNavigate={onNavigate} />

        {/* Channels — built from the user's connected accounts */}
        <NavGroupHeading title="Channels" />
        {channels.length > 0 ? (
          <NavLinks
            activeHref={activeHref}
            onNavigate={onNavigate}
            label="Channels"
            items={channels.map((c) => ({
              href: channelHref(c.id),
              label: c.label,
              icon: iconFor(c.id),
            }))}
          />
        ) : (
          <nav className="space-y-0.5 px-2">
            <Link
              href="/social?tab=accounts"
              onClick={onNavigate}
              title="Connect a channel"
              className="group flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium text-muted-foreground/70 transition-all duration-150 hover:bg-secondary/70 hover:text-foreground"
            >
              <Plug className="h-[18px] w-[18px] shrink-0" />
              <span className="truncate">Connect a channel</span>
            </Link>
          </nav>
        )}

        <div className="mt-2">
          {menu.groups.map((group) => (
            <NavGroup key={group.title} title={group.title} items={group.items} activeHref={activeHref} onNavigate={onNavigate} defaultOpen={group.title === "Engage" || group.title === YOUR_TOOLS_TITLE} />
          ))}
          {menu.canToggle && (
            <div className="border-t border-border px-3 py-2">
              <button
                type="button"
                onClick={toggleShowAll}
                aria-pressed={showAll}
                className="flex min-h-11 w-full items-center justify-between rounded-lg px-2 text-start text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:min-h-9"
              >
                <span>{showAll ? "Show fewer tools" : "Show all tools"}</span>
                {!showAll && menu.hiddenCount > 0 && <span className="rounded-full bg-secondary px-1.5 text-[11px] tabular-nums">{menu.hiddenCount} more</span>}
              </button>
            </div>
          )}
        </div>


        <div className="mt-4 px-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px] uppercase tracking-wider text-muted-foreground">
            <span>Recent chats</span>
            <Link
              href="/chat"
              onClick={onNavigate}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-secondary hover:text-foreground"
              aria-label="New chat"
            >
              <Plus className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>

        <div className="px-2 pb-2">
          {chats.length === 0 ? (
            <p className="px-2 text-xs text-muted-foreground">No chats yet.</p>
          ) : (
            chats.map((c) => {
              const active = pathname === `/chat/${c.id}`;
              return (
                <Link
                  key={c.id}
                  href={`/chat/${c.id}`}
                  onClick={onNavigate}
                  className={cn(
                    "group block rounded-lg px-2.5 py-2 text-xs transition-colors duration-150",
                    active
                      ? "bg-secondary text-foreground"
                      : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground"
                  )}
                >
                  <div className="truncate font-medium">{c.title}</div>
                  <div className="mt-0.5 text-[10px] opacity-60">{timeAgo(c.updated_at)}</div>
                </Link>
              );
            })
          )}
        </div>
      </div>

      <div className="space-y-2 border-t border-border p-3">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={dark ? "Light mode" : "Dark mode"}
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">{dark ? "Light mode" : "Dark mode"}</span>
          </button>
          <span className="flex items-center gap-0.5 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
            <Command className="h-2.5 w-2.5" />K
          </span>
        </div>
        <div className="truncate text-xs text-muted-foreground" title={userEmail}>
          {userEmail}
        </div>
        <Link href="/settings/integrations" onClick={onNavigate}>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start transition-colors hover:bg-secondary/70"
          >
            <Plug className="h-3.5 w-3.5" /> Connections
          </Button>
        </Link>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="w-full justify-start transition-colors hover:bg-secondary/70"
          disabled={signingOut}
          onClick={handleSignOut}
        >
          <LogOut className="h-3.5 w-3.5" />
          {signingOut ? "Signing out..." : "Sign out"}
        </Button>
      </div>
    </aside>
  );
}
