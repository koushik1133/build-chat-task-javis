/** What the app shell (menu, workspace switcher, pins, recent chats, top bar) is given. Types only. */
import type { Area } from "@/lib/auth/roles";

/** Which areas the caller may open, and the workspace's business type. */
export interface ShellMenu {
  can: Partial<Record<Area, boolean>>;
  /** Which of them the caller may also change. */
  edit?: Partial<Record<Area, boolean>>;
  businessType: string | null;
}
export interface ShellOrg {
  id: string;
  name: string;
  slug: string;
  role: string;
  isOwner?: boolean;
}
export interface ShellFavorite {
  id: string;
  label: string;
  href: string;
}
export interface ShellChat {
  id: string;
  title: string;
  updated_at: string;
}
export interface FeedItem {
  id: string;
  title: string;
  body: string | null;
  read: boolean;
  created_at: string;
  /** "outbox" rows come from notification_outbox (in_app channel). */
  source?: "outbox";
  data?: Record<string, unknown> | null;
}
/** The bell's list and both top bar counts. `approvals` is null for someone who may not see approvals. */
export interface ShellFeed {
  notifications: FeedItem[];
  unread: number;
  approvals: number | null;
  /** Changes when the workspace, role or areas this answer was made for change. The shell starts again when it does. */
  access?: string;
}
export interface ShellBootstrap {
  menu: ShellMenu;
  orgs: ShellOrg[];
  activeOrgId: string;
  favorites: ShellFavorite[];
  chats: ShellChat[];
  feed: ShellFeed;
}
