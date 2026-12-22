"use client";

import { useEffect, useSyncExternalStore } from "react";
import { getServerShell, getShell, startFeedPolling, subscribeShell, type ShellState } from "@/lib/nav/shell-store";

export function useShell(): ShellState {
  return useSyncExternalStore(subscribeShell, getShell, getServerShell);
}

/** The notification feed, kept fresh while the caller is mounted. */
export function useShellFeed() {
  useEffect(() => startFeedPolling(), []);
  return useShell().feed;
}
