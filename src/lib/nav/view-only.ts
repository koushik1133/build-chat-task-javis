/**
 * Keeping controls that change things away from someone who may only look.
 *
 * One rule for the whole signed-in app, pop-ups and side panels included: work out which part of the workspace a
 * control belongs to, and when the person cannot edit that part, hide it if it is one that writes. The server refuses
 * the same requests on its own; this only stops the screen offering them.
 *
 * Markup hooks, nearest one wins:
 *   data-edit-area="billing"  this subtree belongs to another area than its page
 *   data-own-action           the person may always use what is in here (their own things, dialogs, the shell)
 *   data-creates              writes, whatever it is called
 */
import type { Area, Role } from "@/lib/auth/roles";

/** "self" pages hold a person's own things, which every role may change. */
export type PageArea = Area | "self" | null;

const PAGES: Readonly<Record<string, PageArea>> = {
  "/ads": "ads",
  "/agency": "crm",
  "/agents": "agents",
  "/analytics": "reports",
  "/approvals": "agents",
  "/assets": "billing",
  "/automations": "agents",
  "/billing": "billing",
  "/books": "books",
  "/build": "sites",
  "/calendar": "calendar",
  "/channels": "messaging",
  "/chat": "knowledge",
  "/contracts": "crm",
  "/crm": "crm",
  "/dispatch": "calendar",
  "/documents": "crm",
  "/domains": "knowledge",
  "/engagement": "crm",
  "/events": "billing",
  "/files": "knowledge",
  "/finance": "billing",
  "/fundraising": "billing",
  "/github": "agents",
  "/helpdesk": "helpdesk",
  "/home": null,
  "/inbox": "agents",
  "/insights": "reports",
  "/inventory": "billing",
  "/knowledge": "knowledge",
  "/leads": "leads",
  "/learning": "knowledge",
  "/learning/training": "self",
  "/manufacturing": "billing",
  "/manufacturing/floor": "production",
  "/marketing": "crm",
  "/marketplace": "agents",
  "/memberships": "billing",
  "/messaging": "messaging",
  "/onboarding": "settings",
  "/orders": "billing",
  "/people": "self",
  "/pos": "pos",
  "/procurement": "billing",
  "/production": "production",
  "/projects": "tasks",
  "/property": "billing",
  "/r": "crm",
  "/recruiting": "team",
  "/reports": "reports",
  "/reputation": "crm",
  "/restaurant": "pos",
  "/sales": "crm",
  "/settings": "settings",
  "/settings/accounting": "billing",
  "/settings/api-keys": "self",
  "/settings/calendar-sync": "calendar",
  "/settings/notifications": "self",
  "/settings/security": "self",
  "/settings/team": "team",
  "/settings/widgets": "sites",
  "/shipping": "billing",
  "/social": "social",
  // Staff file their own expense claims here; a view-only role may not.
  "/spend": null,
  "/strategy": "knowledge",
  "/tasks": "tasks",
  "/tax": "billing",
  "/time-clock": "self",
  "/voice": "messaging",
  "/workforce": "team",
};

export function pageEditArea(pathname: string): PageArea {
  let best = "";
  for (const href of Object.keys(PAGES)) {
    if ((pathname === href || pathname.startsWith(`${href}/`)) && href.length > best.length) best = href;
  }
  return best ? PAGES[best] : null;
}

export interface EditAccess {
  role: string | Role | null;
  /** Missing until the menu has loaded. */
  edit?: Partial<Record<Area, boolean>>;
}

export function cannotEdit(area: PageArea, access: EditAccess): boolean {
  if (area === "self") return false;
  if (area && access.edit) return access.edit[area] === false;
  return access.role === "viewer";
}

/** True when there is anything this person may not edit; owners and admins are never looked at. */
export function isRestricted(access: EditAccess): boolean {
  return access.role === "viewer" || Object.values(access.edit ?? {}).includes(false);
}

export interface ControlInfo {
  label: string;
  /** lucide icon names on the control, e.g. "trash-2". */
  icons: readonly string[];
  /** Submits a form that is not a search. */
  submits: boolean;
  /** data-creates. */
  marked: boolean;
  /** A tab, a filter chip, a close button: changes what is shown, nothing else. */
  viewToggle: boolean;
  isSwitch: boolean;
  /** A title or card that opens a record, whose words are the record's and not an action. */
  recordLike: boolean;
  /** A text link, as opposed to a button or a link drawn as one. */
  plainLink: boolean;
}

/** Words a control can start with that only change what is on screen, or concern the person's own session. */
const READS =
  /^(view|open(?! (a )?(till|register))|show|hide|see|search|find|filter|clear(?! sample)|export|download|print|copy(?! (to|last))|preview|refresh|reload|retry$|try again|close($| menu| \|)|cancel( edit)?$|done$|back($| to (list|home|records|templates|your|calendar))|next|previous|expand|collapse|sort|compare|load more|learn more|details|select($| all)|deselect|zoom|today|this (week|month|year)|sign (in|out)|read|got it|link copied|never mind|dismiss|skip|go (to|home)|help|apply filter|mark (all )?(as )?read)\b/i;

const WRITES =
  /^(\+|(add|new|create|edit|delete|remove|save|send|resend|pay|record|publish|unpublish|upload|import|approve|reject|decline|archive|unarchive|restore|duplicate|merge|void|refund|issue|receive|adjust|transfer|convert|mark|assign|reassign|unassign|invite|revoke|connect|disconnect|reconnect|enable|disable|activate|deactivate|reactivate|pause|resume|start|stop|run|generate|regenerate|schedule|reschedule|book|register|enrol|enroll|charge|collect|confirm|complete|reopen|cancel|rotate|reset|sync|launch|rename|move|set|update|change|replace|apply|submit|post|reply|check in|check out|clock in|clock out|redeem|award|grant|allocate|reconcile|match|unmatch|lock|unlock|snooze|resolve|escalate|renew|extend|request|log|attach|detach|link|unlink|clone|push|buy|make|draft|ask for|sell|seat|ship|share|swap|terminate|end|finish|release|reverse|deploy|install|reinstall|use|load sample|clear sample|explore with sample|write off|discard|take over|choose file|drop|verify|erase|queue|test|email|unsubscribe|rebuild|recalculate|retry (charge|now|run)|block|categori[sz]e|auto-match|copy (to|last)|split|join|snap|waive|withdraw|re-check|re-issue|put back|prepare|return|undo|enter counts|manual entry|try with|deliver to|text message|show on wall|on the wall|tap when|ai (suggest|draft)|explain with ai|grade|restart|no[- ]show$|manager:|suggest|teach|research|summari[sz]e|fix|keep|turn (on|off)|switch (on|off)|close|open|sign|accept|ignore|exclude|include|deactivate|disburse|file)\b)/i;

const WRITE_ICONS = /^(trash(-2)?|pencil(-line)?|pen(-line)?|square-pen|file-pen(-line)?|file-plus(-2)?|user-plus|user-minus|upload(-cloud)?|cloud-upload|send(-horizontal)?|save)$/;
const PLUS_ICONS = /^(plus(-circle)?|circle-plus|plus-square|square-plus)$/;

export function isWriteControl(c: ControlInfo): boolean {
  if (c.marked) return true;
  if (c.viewToggle) return false;
  const label = c.label.replace(/\s+/g, " ").trim();
  if (READS.test(label)) return false;
  if (c.isSwitch) return true;
  if (c.icons.some((i) => PLUS_ICONS.test(i))) return true;
  if (c.recordLike) return false;
  if (c.plainLink) return false;
  return c.submits || c.icons.some((i) => WRITE_ICONS.test(i)) || WRITES.test(label);
}

/** Invoices, quotes and deposits are billing's, on whichever page their button sits. */
function areaNamedBy(label: string, pageArea: PageArea): PageArea {
  return pageArea !== "pos" && /\b(invoices?|quotes?|credit notes?|deposits?)\b/i.test(label) ? "billing" : pageArea;
}

const CONTROLS = 'button, a[href], input[type="submit"], [role="menuitem"], [role="switch"], [data-creates]';

export function describeControl(el: Element): ControlInfo {
  const tag = el.tagName.toLowerCase();
  const role = el.getAttribute("role");
  const classes = el.getAttribute("class") ?? "";
  const designed = el.getAttribute("data-button") !== null;
  const icons: string[] = [];
  for (const svg of Array.from(el.querySelectorAll("svg"))) {
    for (const m of (svg.getAttribute("class") ?? "").matchAll(/\blucide-([a-z0-9-]+)/g)) icons.push(m[1]);
  }
  const form = el.closest("form");
  return {
    label: el.getAttribute("aria-label") || el.textContent?.trim() || el.getAttribute("value") || el.getAttribute("title") || "",
    icons,
    submits: el.getAttribute("type") === "submit" && !!form && form.getAttribute("role") !== "search" && !form.querySelector('input[type="search"]'),
    marked: el.getAttribute("data-creates") !== null,
    viewToggle: role === "tab" || role === "option" || el.getAttribute("aria-pressed") !== null || el.getAttribute("data-dialog-close") !== null,
    isSwitch: role === "switch",
    recordLike:
      !designed && role !== "menuitem" && (!!el.querySelector("div, p, h1, h2, h3, h4, li, table") || /\btruncate\b|\bline-clamp-/.test(classes) || /hover:underline/.test(classes) || (/\btext-(left|start)\b/.test(classes) && /\bfont-medium\b/.test(classes))),
    plainLink: tag === "a" && !designed && role !== "menuitem",
  };
}

/** Sets data-writes (hidden by globals.css) on every control under `root` this person cannot use, and clears it elsewhere. */
export function markWriteControls(root: ParentNode, access: EditAccess, pathname: string): void {
  const pageArea = pageEditArea(pathname);
  for (const el of Array.from(root.querySelectorAll(CONTROLS))) {
    const holder = el.closest("[data-own-action], [data-edit-area]");
    let hide = false;
    if (holder?.getAttribute("data-own-action") === null || holder === null) {
      const info = describeControl(el);
      const area = (holder?.getAttribute("data-edit-area") as Area | null) ?? areaNamedBy(info.label, pageArea);
      hide = cannotEdit(area, access) && isWriteControl(info);
    }
    if (hide) el.setAttribute("data-writes", "");
    else if (el.getAttribute("data-writes") !== null) el.removeAttribute("data-writes");
  }
}
