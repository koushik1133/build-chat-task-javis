"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { cannotEdit, isRestricted, markWriteControls, pageEditArea, type EditAccess } from "@/lib/nav/view-only";
import { getServerShell, getShell, startFeedPolling, subscribeShell, type ShellState } from "@/lib/nav/shell-store";

export function useShell(): ShellState {
  return useSyncExternalStore(subscribeShell, getShell, getServerShell);
}

/** The notification feed, kept fresh while the caller is mounted. */
export function useShellFeed() {
  useEffect(() => startFeedPolling(), []);
  return useShell().feed;
}

function useEditAccess(): EditAccess {
  const { orgs, activeOrgId, menu } = useShell();
  return { role: orgs.find((o) => o.id === activeOrgId)?.role ?? null, edit: menu?.edit };
}

/** The signed-in person can only look at the part of the workspace this page belongs to. */
export function useViewOnly(): boolean {
  const access = useEditAccess();
  const pathname = usePathname() ?? "";
  return cannotEdit(pageEditArea(pathname), access);
}

/** Hides what this person cannot use, on the page and in everything that opens over it. Mounted once, by the shell. */
export function useViewOnlyControls() {
  const access = useEditAccess();
  const pathname = usePathname() ?? "";
  const key = JSON.stringify(access);
  useEffect(() => {
    const now = JSON.parse(key) as EditAccess;
    if (!isRestricted(now)) return;
    const run = () => markWriteControls(document.body, now, pathname);
    run();
    const watcher = new MutationObserver(run);
    watcher.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "aria-pressed", "type", "data-creates", "data-edit-area", "data-own-action"] });
    return () => {
      watcher.disconnect();
      for (const el of Array.from(document.body.querySelectorAll("[data-writes]"))) el.removeAttribute("data-writes");
    };
  }, [key, pathname]);
}
