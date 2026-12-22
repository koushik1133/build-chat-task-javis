"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, X } from "lucide-react";
import { cn, timeAgo } from "@/lib/utils";
import { useRouter } from "next/navigation";
import { CategoryIcon } from "@/components/category-icon";
import { NavLink } from "@/components/nav-link";
import { useShellFeed } from "@/lib/nav/use-shell";
import { getShell, mutateFeed, refreshFeed } from "@/lib/nav/shell-store";
import type { FeedItem } from "@/lib/nav/shell-types";

type Notification = FeedItem;

export const NOTIFICATIONS_REFRESH = "javis:notifications-refresh";

type NotificationBellProps = {
  /** inline = toolbar button (Production header). fixed = top-right overlay (all other pages). */
  variant?: "inline" | "header";
};

function inferNotificationPath(title: string, body: string | null): string {
  const t = title.toLowerCase();
  const b = (body ?? "").toLowerCase();
  if (t.includes("agent") || b.includes("agent") || b.includes("brief") || b.includes("report")) {
    return "/agents";
  }
  if (t.includes("task") || b.includes("task")) {
    return "/tasks";
  }
  if (t.includes("lead") || b.includes("lead") || t.includes("publish") || b.includes("publish")) {
    return "/analytics";
  }
  if (t.includes("strategy") || b.includes("strategy")) {
    return "/strategy";
  }
  if (t.includes("chat") || b.includes("chat") || t.includes("session") || b.includes("session")) {
    return "/chat";
  }
  if (t.includes("production") || b.includes("production") || t.includes("kanban") || b.includes("kanban")) {
    return "/production";
  }
  return "/agents"; // default destination
}

const NONE: Notification[] = [];

export function NotificationBell({ variant = "inline" }: NotificationBellProps) {
  const router = useRouter();
  // One shared feed, refreshed once a minute and when the tab comes back, however many bells are mounted.
  const feed = useShellFeed();
  const notifications = feed?.notifications ?? NONE;
  const unread = feed?.unread ?? 0;
  const [showNotifs, setShowNotifs] = useState(false);
  const [toast, setToast] = useState<Notification | null>(null);
  const seenIdsRef = useRef<Set<string> | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const showToast = useCallback((n: Notification) => {
    setToast(n);
    setShowNotifs(true);
    window.setTimeout(() => setToast(null), 6000);
  }, []);

  // Announce what was not there last time; the first feed seen is not news.
  useEffect(() => {
    if (!feed) return;
    const fresh = seenIdsRef.current ? feed.notifications.filter((n) => !seenIdsRef.current?.has(n.id)) : [];
    seenIdsRef.current = new Set(feed.notifications.map((n) => n.id));
    if (fresh.length > 0) showToast(fresh[0]);
  }, [feed, showToast]);

  useEffect(() => {
    const onRefresh = (e: Event) => {
      const detail = (e as CustomEvent<Notification | undefined>).detail;
      if (!detail?.id) {
        void refreshFeed(true).then(() => setShowNotifs(true));
        return;
      }
      if (getShell().feed?.notifications.some((n) => n.id === detail.id)) return;
      seenIdsRef.current?.add(detail.id);
      mutateFeed((f) => ({ ...f, notifications: [detail, ...f.notifications], unread: f.unread + 1 }));
      showToast(detail);
      void refreshFeed(true);
    };
    window.addEventListener(NOTIFICATIONS_REFRESH, onRefresh);
    return () => window.removeEventListener(NOTIFICATIONS_REFRESH, onRefresh);
  }, [showToast]);

  useEffect(() => {
    if (!showNotifs) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setShowNotifs(false);
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showNotifs]);

  const patch = (url: string, body: object) =>
    fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);

  /** Show rows as read at once, then read the server's answer back. */
  function markLocallyRead(isRead: (n: Notification) => boolean, unreadAfter: (unread: number) => number) {
    mutateFeed((f) => ({ ...f, notifications: f.notifications.map((n) => (isRead(n) ? { ...n, read: true } : n)), unread: Math.max(0, unreadAfter(f.unread)) }));
  }

  function markAllRead() {
    markLocallyRead(() => true, () => 0);
    void Promise.all([patch("/api/notifications", { all: true }), patch("/api/notifications/outbox", { all: true, read: true })]).then(() => refreshFeed(true));
  }

  function markRead(id: string, source?: "outbox") {
    markLocallyRead((n) => n.id === id, (u) => u - 1);
    void patch(source === "outbox" ? "/api/notifications/outbox" : "/api/notifications", { ids: [id], read: true }).then(() => refreshFeed(true));
  }

  /** Opening the panel reads the feed afresh. In-app (outbox) rows count as read once it is open. */
  function openPanel() {
    const outboxUnread = notifications.filter((n) => n.source === "outbox" && !n.read);
    if (outboxUnread.length === 0) return void refreshFeed();
    const ids = new Set(outboxUnread.map((n) => n.id));
    markLocallyRead((n) => ids.has(n.id), (u) => u - ids.size);
    void patch("/api/notifications/outbox", { ids: [...ids], read: true }).then(() => refreshFeed(true));
  }

  const handleNotifClick = (n: Notification) => {
    if (!n.read) {
      markRead(n.id, n.source);
    }
    const link = typeof n.data?.href === "string" && n.data.href.startsWith("/") && !n.data.href.startsWith("//") ? n.data.href : null;
    const path = link ?? inferNotificationPath(n.title, n.body);
    router.push(path);
    setShowNotifs(false);
  };

  const inHeader = variant === "header";

  return (
    <>
      {showNotifs && (
        <div
          role="presentation"
          className="fixed inset-0 z-40 bg-transparent"
          onClick={() => setShowNotifs(false)}
        />
      )}

      {/* Toast popup */}
      {toast && (
        <div
          className={cn(
            "fixed end-4 z-[60] w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-border bg-card shadow-2xl animate-in slide-in-from-top-2 fade-in duration-300",
            inHeader ? "top-14" : "top-20 lg:top-4"
          )}
        >
          <div className="flex items-start gap-3 p-4">
            <div className="rounded-lg bg-primary/10 p-2 shrink-0">
              <Bell className="h-4 w-4 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold">{toast.title}</p>
              {toast.body && (
                <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">{toast.body}</p>
              )}
            </div>
            <button
              onClick={() => setToast(null)}
              className="text-muted-foreground hover:text-foreground shrink-0"
              aria-label="Dismiss"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      <div
        ref={panelRef}
        className={cn("relative", showNotifs && "z-50")}
      >
        <button
          onClick={() => {
            setShowNotifs(v => !v);
            if (!showNotifs) openPanel();
          }}
          className={cn(
            "flex items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors relative",
            inHeader ? "h-9 w-9" : "h-7 w-7"
          )}
          title="Notifications"
          aria-label="Notifications"
        >
          {unread > 0 && (
            <span className="absolute -end-0.5 -top-0.5 flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
            </span>
          )}
          <Bell className="h-4 w-4" />
        </button>

        {showNotifs && (
          <div className="absolute end-0 top-full z-50 mt-2 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-border bg-card shadow-2xl max-h-[min(24rem,70vh)] overflow-hidden flex flex-col animate-in fade-in slide-in-from-top-2 duration-150">
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-border shrink-0">
              <span className="text-sm font-semibold">Notifications</span>
              {unread > 0 && (
                <button
                  className="text-xs text-primary hover:underline"
                  onClick={markAllRead}
                >
                  Mark all read
                </button>
              )}
            </div>
            <div className="overflow-y-auto flex-1">
              {notifications.length === 0 ? (
                <p className="text-xs text-muted-foreground p-6 text-center">No notifications yet</p>
              ) : (
                notifications.slice(0, 20).map(n => (
                  <button
                    key={n.id}
                    onClick={() => handleNotifClick(n)}
                    className={cn(
                      "w-full text-start px-3 py-2.5 border-b border-border/50 last:border-0 hover:bg-secondary/40 transition-colors block",
                      !n.read && "bg-primary/5 font-medium"
                    )}
                  >
                    <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                      <CategoryIcon category={typeof n.data?.category === "string" ? n.data.category : null} className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 truncate">{n.title}</span>
                    </p>
                    {n.body && (
                      <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2">{n.body}</p>
                    )}
                    <p className="text-[10px] text-muted-foreground mt-1">{timeAgo(n.created_at)}</p>
                  </button>
                ))
              )}
            </div>
            <NavLink
              href="/inbox"
              onClick={() => setShowNotifs(false)}
              className="shrink-0 border-t border-border px-3 py-2 text-center text-xs font-medium text-primary hover:bg-secondary/40"
            >
              View all
            </NavLink>
          </div>
        )}
      </div>
    </>
  );
}

export function dispatchNotificationRefresh(notification?: Notification) {
  window.dispatchEvent(new CustomEvent(NOTIFICATIONS_REFRESH, { detail: notification }));
}
