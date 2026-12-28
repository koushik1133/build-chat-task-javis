/**
 * The reads behind the app shell. Every function takes an already resolved `Scope` (or the id it carries), and applies
 * the same area gates the one-purpose endpoints do, so combining them into one request shows nobody anything new.
 */
import { query, queryOne } from "@/lib/dsql";
import { AREAS, type Area } from "@/lib/auth/roles";
import { listUserOrgs, type Scope } from "@/lib/auth/scope";
import { countApprovals, expireStaleApprovals } from "@/lib/approvals/pending";
import { getWorkspaceBusinessType } from "@/lib/business-type/store";
import { countUnreadInApp, listOutbox, parseOutboxData } from "@/lib/notifications/outbox";
import { listFavorites } from "@/lib/recent/store";
import type { FeedItem, ShellFeed, ShellMenu, ShellOrg } from "@/lib/nav/shell-types";

export async function loadShellMenu(scope: Scope): Promise<ShellMenu> {
  const can: Partial<Record<Area, boolean>> = {};
  const edit: Partial<Record<Area, boolean>> = {};
  for (const a of AREAS) {
    can[a] = scope.can(a);
    edit[a] = scope.can(a, true);
  }
  const businessType = await getWorkspaceBusinessType(scope.dataId).catch(() => null);
  return { can, edit, businessType };
}

export async function loadShellOrgs(userId: string): Promise<ShellOrg[]> {
  const rows = await listUserOrgs(userId).catch(() => []);
  return rows.map((o) => ({ id: o.id, name: o.name, slug: o.slug, role: o.role, isOwner: o.owner_user_id === userId }));
}

export function listRecentChats(dataId: string) {
  return query<{ id: string; title: string; updated_at: string }>(
    `SELECT id, title, updated_at
     FROM chats
     WHERE user_id = $1
     ORDER BY updated_at DESC
     LIMIT 50`,
    [dataId]
  ).catch((err) => {
    console.error("[chats] list failed:", err);
    return [];
  });
}

/** The person's own notification rows. */
export async function loadPersonalNotifications(userId: string) {
  const notifications = await query<FeedItem>(
    `SELECT id, title, body, read, created_at FROM notifications
     WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`,
    [userId]
  ).catch(() => []);
  const unread = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM notifications WHERE user_id = $1 AND read = false`,
    [userId]
  ).catch(() => ({ count: "0" }));
  return { notifications, unread: parseInt(unread?.count ?? "0", 10) };
}

/** The unread in-app messages for everyone or for this person, in the bell's shape. */
export async function loadInAppUnread(dataId: string, member: string) {
  const [rows, unread] = await Promise.all([listOutbox(dataId, { unreadInApp: true, member, limit: 30 }), countUnreadInApp(dataId, member)]);
  const notifications = rows.map((r) => ({
    id: r.id,
    title: r.subject ?? "Notification",
    body: r.body,
    read: false,
    created_at: r.created_at,
    data: parseOutboxData(r),
  }));
  return { notifications, unread };
}

async function pendingApprovals(scope: Scope): Promise<number | null> {
  if (!scope.can("agents")) return null;
  await expireStaleApprovals(scope.dataId);
  return countApprovals(scope.dataId, "pending");
}

/** Whose data, in which role, with which areas: one short string the browser can compare. */
export function accessStamp(scope: Scope): string {
  return `${scope.dataId}:${scope.role}:${AREAS.map((a) => (scope.can(a, true) ? 2 : scope.can(a) ? 1 : 0)).join("")}`;
}

export async function loadShellFeed(scope: Scope): Promise<ShellFeed> {
  const [personal, inApp, approvals] = await Promise.all([
    loadPersonalNotifications(scope.userId),
    loadInAppUnread(scope.dataId, scope.userId).catch(() => ({ notifications: [], unread: 0 })),
    pendingApprovals(scope),
  ]);
  const notifications: FeedItem[] = [...inApp.notifications.map((n) => ({ ...n, source: "outbox" as const })), ...personal.notifications].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );
  return { notifications, unread: personal.unread + inApp.unread, approvals, access: accessStamp(scope) };
}

export async function loadShellFavorites(scope: Scope) {
  return listFavorites(scope.dataId, scope.userId).catch(() => []);
}
