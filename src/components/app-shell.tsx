"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { Sidebar } from "@/components/sidebar";
import type { ChannelNavItem } from "@/lib/nav/channel-nav";
import { GlobalNotificationBell } from "@/components/global-notification-bell";
import { KERNELHUB_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";
import { CopilotDrawer } from "@/components/copilot-drawer";
import { HelpMenu } from "@/components/help-menu";
import { SearchButton } from "@/components/search-button";
import { PageAccess } from "@/components/page-access";
import { useViewOnly } from "@/lib/nav/use-shell";
import { watchForSignOut } from "@/lib/nav/signed-out";
import { GlobalShortcuts } from "@/components/global-shortcuts";
import { BUSINESS_TYPE_EVENT, CHATS_CHANGED_EVENT, FAVORITES_CHANGED_EVENT, forgetShell, refreshChats, refreshFavorites, refreshMenu, startShell } from "@/lib/nav/shell-store";

// Product tour only renders for first-time visitors; keep it out of the shell chunk.
const ProductTour = dynamic(() => import("@/components/product-tour").then((m) => m.ProductTour), { ssr: false });

export function AppShell({
  userEmail,
  children,
  channels = [],
  viewerId,
  workspaceId,
}: {
  userEmail: string;
  /** Who is signed in and whose data is showing: the shell reloads when either changes, and only then. */
  viewerId: string;
  workspaceId: string;
  children: React.ReactNode;
  /** Connected channels, resolved on the server for the first paint. */
  channels?: ChannelNavItem[];
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = usePathname();

  // The store outlives this component: a sign-in that ends without a page load must not leave it behind.
  useEffect(() => forgetShell, []);

  // A device signed out elsewhere goes to sign in on its next refused request, not at the next poll.
  useEffect(() => watchForSignOut(), []);

  // One request for the menu, workspaces, pins, chats and bell. The pathname is only here so a failed load is
  // tried again on the next page; once loaded this does nothing.
  useEffect(() => {
    void startShell(viewerId, workspaceId);
  }, [viewerId, workspaceId, pathname]);

  useEffect(() => {
    const events: Array<[string, () => void]> = [
      [BUSINESS_TYPE_EVENT, () => void refreshMenu()],
      [FAVORITES_CHANGED_EVENT, () => void refreshFavorites()],
      [CHATS_CHANGED_EVENT, () => void refreshChats()],
    ];
    events.forEach(([name, handler]) => window.addEventListener(name, handler));
    return () => events.forEach(([name, handler]) => window.removeEventListener(name, handler));
  }, []);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const onChange = () => {
      if (mq.matches) setMobileOpen(false);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    if (mobileOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [mobileOpen]);

  // A view-only role can change nothing, so it is not offered buttons that add things (see globals.css).
  const viewOnly = useViewOnly();

  return (
    <div className="flex h-[100dvh] w-screen overflow-hidden" data-view-only={viewOnly || undefined}>
      {mobileOpen && (
        <button
          type="button"
          aria-label="Close navigation"
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[2px] lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      <Sidebar
        userEmail={userEmail}
        initialChannels={channels}
        mobileOpen={mobileOpen}
        onNavigate={() => setMobileOpen(false)}
        onClose={() => setMobileOpen(false)}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <header className="relative z-[35] flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-card px-3 sm:px-4">
          <button
            type="button"
            aria-label="Open navigation"
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen(v => !v)}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9 sm:w-9 lg:hidden"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
          <span className="min-w-0 truncate text-sm font-semibold tracking-tight lg:hidden">{KERNELHUB_NAME}</span>
          <SearchButton className="ms-auto shrink-0 lg:ms-0 lg:w-80" />
          <div className="flex shrink-0 items-center gap-1 sm:gap-2 lg:ms-auto">
            <CopilotDrawer />
            <GlobalNotificationBell />
            <HelpMenu />
          </div>
        </header>

        <main className={cn("min-h-0 min-w-0 flex-1 overflow-hidden bg-background")}>
          <PageAccess pathname={pathname}>{children}</PageAccess>
        </main>
        <GlobalShortcuts />
        <ProductTour />
      </div>
    </div>
  );
}
