/**
 * One store for what the app shell shows, shared by the sidebar, pinned pages and top bar, so each thing is asked for
 * once. A page load makes one request (`/api/nav/bootstrap`); after that only what changed is read again, and the
 * notification feed is polled once a minute while the tab is visible, however many bells are on screen.
 *
 * Framework free (React binds to it in `use-shell.ts`). Browser only: nothing here runs during server rendering.
 */
import type { FeedItem, ShellBootstrap, ShellChat, ShellFavorite, ShellFeed, ShellMenu, ShellOrg } from "@/lib/nav/shell-types";

export const FEED_POLL_MS = 60_000;
/** Returning to a tab fires both `focus` and `visibilitychange`; this keeps it to one request. */
export const FEED_MIN_GAP_MS = 5_000;

/** Say these on `window` when something the shell lists has changed. */
export const BUSINESS_TYPE_EVENT = "kh:business-type";
export const FAVORITES_CHANGED_EVENT = "kh:favorites-changed";
export const CHATS_CHANGED_EVENT = "kh:chats-changed";

export interface ShellState {
  menu: ShellMenu | null;
  orgs: ShellOrg[];
  activeOrgId: string | null;
  favorites: ShellFavorite[];
  chats: ShellChat[];
  /** The chat list has arrived, so "not in the list" means something. */
  chatsLoaded: boolean;
  feed: ShellFeed | null;
}

export const EMPTY_SHELL: ShellState = { menu: null, orgs: [], activeOrgId: null, favorites: [], chats: [], chatsLoaded: false, feed: null };
const EMPTY_FEED: ShellFeed = { notifications: [], unread: 0, approvals: null };

type Slice = "menu" | "favorites" | "chats" | "feed";

let state = EMPTY_SHELL;
let owner: { viewer: string; workspace: string } | null = null;
/** Bumped when the person or workspace changes; answers to older questions are dropped. */
let epoch = 0;
/** Per slice: only the newest question's answer is kept, and a local change outdates what is in flight. */
const seq: Record<Slice, number> = { menu: 0, favorites: 0, chats: 0, feed: 0 };
let boot: "none" | "pending" | "done" = "none";
let feedPending: Promise<void> | null = null;
let feedAskedAt = 0;
/** What the server last said this person may see. Null until the first answer. */
let access: string | null = null;
const listeners = new Set<() => void>();

export const getShell = () => state;
export const getServerShell = () => EMPTY_SHELL;

function set(patch: Partial<ShellState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function subscribeShell(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Leaving the signed-in screens: nothing is kept for whoever signs in next in this tab, not even for one frame. */
export function forgetShell(): void {
  owner = null;
  epoch += 1;
  boot = "none";
  feedPending = null;
  access = null;
  set(EMPTY_SHELL);
}

/**
 * Access was taken away or changed, or this sign-in ended. Nothing on screen can be trusted, so it is dropped and the
 * page is loaded again: the server then shows what this person may see now, or the sign-in page.
 */
function startAgain() {
  forgetShell();
  window.location?.reload();
}

/** Note what an answer was made for; true when that is no longer what the screen was built from. */
function accessChanged(feed: ShellFeed | null | undefined): boolean {
  if (!feed?.access) return false;
  if (access !== null && access !== feed.access) return true;
  access = feed.access;
  return false;
}

/** The status says whether to forget what is on screen (signed out, refused) or keep it (a passing failure). */
async function getJson<T>(url: string): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, status: 0 };
  }
}
const refused = (status: number) => status === 401 || status === 403;

/**
 * Load the shell for this person in this workspace. Calling it again for the same pair does nothing, unless the first
 * try failed. A different pair forgets the old one first.
 */
export async function startShell(viewer: string, workspace: string): Promise<void> {
  if (!owner || owner.viewer !== viewer || owner.workspace !== workspace) {
    // The workspaces a person belongs to do not change with the one they are in, so the switcher stays put.
    const orgs = owner?.viewer === viewer ? state.orgs : [];
    owner = { viewer, workspace };
    epoch += 1;
    boot = "none";
    feedPending = null;
    access = null;
    state = EMPTY_SHELL;
    set({ orgs });
  }
  if (boot !== "none") return;
  boot = "pending";
  const mine = epoch;
  const before = { ...seq };
  const asked = ++seq.feed;
  feedAskedAt = Date.now();
  const res = await getJson<ShellBootstrap>("/api/nav/bootstrap");
  if (mine !== epoch) return;
  if (!res.ok) {
    boot = "none";
    if (!refused(res.status) && pollers > 0) void refreshFeed();
    return;
  }
  boot = "done";
  const d = res.data;
  if (accessChanged(d.feed)) return startAgain();
  const patch: Partial<ShellState> = { orgs: d.orgs ?? [], activeOrgId: d.activeOrgId ?? null };
  if (seq.menu === before.menu) patch.menu = d.menu ?? null;
  if (seq.favorites === before.favorites) patch.favorites = d.favorites ?? [];
  if (seq.chats === before.chats) Object.assign(patch, { chats: d.chats ?? [], chatsLoaded: true });
  if (seq.feed === asked) patch.feed = d.feed ?? null;
  set(patch);
}

async function refreshSlice<T>(slice: "menu" | "favorites" | "chats", url: string, apply: (data: T) => Partial<ShellState>, forget: Partial<ShellState>): Promise<void> {
  const mine = epoch;
  const asked = ++seq[slice];
  const res = await getJson<T>(url);
  if (mine !== epoch || asked !== seq[slice]) return;
  if (res.ok) set(apply(res.data));
  else if (refused(res.status)) set(forget);
}

export const refreshMenu = () => refreshSlice<ShellMenu>("menu", "/api/nav/menu", (d) => ({ menu: { can: d.can ?? {}, businessType: d.businessType ?? null } }), { menu: null });
export const refreshFavorites = () => refreshSlice<{ favorites?: ShellFavorite[] }>("favorites", "/api/favorites", (d) => ({ favorites: d.favorites ?? [] }), { favorites: [] });
export const refreshChats = () => refreshSlice<{ chats?: ShellChat[] }>("chats", "/api/chats", (d) => ({ chats: d.chats ?? [], chatsLoaded: true }), { chats: [] });

/** A chat page that the list does not know yet (a chat just started) is the one navigation that needs a re-read. */
export function chatMissing(pathname: string, s: Pick<ShellState, "chats" | "chatsLoaded">): boolean {
  const id = /^\/chat\/([^/]+)/.exec(pathname)?.[1];
  return Boolean(id) && s.chatsLoaded && !s.chats.some((c) => c.id === id);
}

/* ─── Notification feed ───────────────────────────────────────────────────── */

export function refreshFeed(force = false): Promise<void> {
  if (feedPending && !force) return feedPending;
  const mine = epoch;
  const asked = ++seq.feed;
  feedAskedAt = Date.now();
  const run = getJson<ShellFeed>("/api/notifications/feed").then((res) => {
    if (mine !== epoch || asked !== seq.feed) return;
    if (res.ok) {
      if (accessChanged(res.data)) startAgain();
      else set({ feed: res.data });
    } else if (res.status === 401 && access !== null) startAgain();
    else if (refused(res.status)) set({ feed: null });
  });
  const tracked: Promise<void> = run.finally(() => {
    if (feedPending === tracked) feedPending = null;
  });
  feedPending = tracked;
  return tracked;
}

/** Change what is on screen ahead of the server; anything already asked for is now out of date. */
export function mutateFeed(change: (feed: ShellFeed) => ShellFeed) {
  seq.feed += 1;
  feedPending = null;
  set({ feed: change(state.feed ?? EMPTY_FEED) });
}

/**
 * The bell's panel was opened: read the feed afresh, then count the in-app rows now on screen as read. The list is not
 * read again after that, because the server only lists unread ones and they would vanish while being read; the next
 * poll takes them away.
 */
export async function openFeedPanel(): Promise<void> {
  const mine = epoch;
  await refreshFeed(true);
  if (mine !== epoch) return;
  const ids = new Set((state.feed?.notifications ?? []).filter((n) => n.source === "outbox" && !n.read).map((n) => n.id));
  if (ids.size === 0) return;
  mutateFeed((f) => ({ ...f, notifications: f.notifications.map((n) => (ids.has(n.id) ? { ...n, read: true } : n)), unread: Math.max(0, f.unread - ids.size) }));
  await fetch("/api/notifications/outbox", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [...ids], read: true }) }).catch(() => undefined);
}

/**
 * What is new since the last look, for the pop-up. Nothing is news on a first look, which includes the first feed after
 * a change of workspace (the old feed is cleared first).
 */
export function arrivals(seen: ReadonlySet<string> | null, feed: ShellFeed | null): { fresh: FeedItem[]; seen: Set<string> | null } {
  if (!feed) return { fresh: [], seen: null };
  return { fresh: seen ? feed.notifications.filter((n) => !seen.has(n.id)) : [], seen: new Set(feed.notifications.map((n) => n.id)) };
}

let pollers = 0;
let stopPolling: (() => void) | null = null;

const visible = () => document.visibilityState === "visible";
const stale = (age: number) => Date.now() - feedAskedAt >= age;

/** Keep the feed fresh while anything shows it. One timer however many callers. */
export function startFeedPolling(): () => void {
  pollers += 1;
  if (pollers === 1) {
    const timer = setInterval(() => {
      if (visible()) void refreshFeed();
    }, FEED_POLL_MS);
    const onReturn = () => {
      if (visible() && boot !== "pending" && stale(FEED_MIN_GAP_MS)) void refreshFeed();
    };
    window.addEventListener("focus", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    // After the current turn, so a shell load started by a parent in the same render is not asked for twice.
    const first = setTimeout(() => {
      if (boot !== "pending" && (!state.feed || stale(FEED_POLL_MS))) void refreshFeed();
    }, 0);
    stopPolling = () => {
      clearInterval(timer);
      clearTimeout(first);
      window.removeEventListener("focus", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    pollers -= 1;
    if (pollers === 0) stopPolling?.();
  };
}
