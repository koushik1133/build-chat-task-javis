/**
 * Business types: what kind of business this workspace is, as the owner would say it.
 *
 * A type is separate from the record packs (starter record types). It decides which setup modules start switched on,
 * which tools lead the menu, and what Home puts in front of the owner first. Nothing is ever hidden for good: the menu
 * has a "show all tools" switch, and every page stays reachable.
 *
 * Pure and client-safe (no database, no icons): the screens map `icon` keys to their own icons.
 */

export const BUSINESS_TYPE_IDS = ["retail", "restaurant", "salon", "fitness", "trades", "events", "school", "nonprofit", "other"] as const;
export type BusinessTypeId = (typeof BUSINESS_TYPE_IDS)[number];

export function isBusinessTypeId(v: unknown): v is BusinessTypeId {
  return typeof v === "string" && (BUSINESS_TYPE_IDS as readonly string[]).includes(v);
}

/** The setup modules the onboarding wizard knows (mirrors the complete-setup request). */
export interface SetupModules {
  booking: boolean;
  invoicing: boolean;
  helpdesk: boolean;
  inventory: boolean;
  voice_mail: boolean;
}

/** What a business of this type usually runs: online booking, a till, stock, jobs and memberships. */
export interface BusinessDefaults {
  booking: boolean;
  till: boolean;
  stock: boolean;
  jobs: boolean;
  memberships: boolean;
}

export type QuickIcon = "sale" | "quote" | "contact" | "booking" | "timer" | "product" | "ticket" | "job" | "membership" | "event" | "staff" | "reorder";

export interface HomeAction {
  href: string;
  label: string;
  text: string;
  icon: QuickIcon;
}

export interface HomeLayout {
  /** The button at the top of Home. */
  primary: { href: string; label: string; icon: QuickIcon };
  /** The quick action cards, in order. */
  quickActions: HomeAction[];
  /** Key numbers shown first, in this order. Anything else follows. */
  kpiOrder: string[];
}

export interface BusinessType {
  id: BusinessTypeId;
  label: string;
  /** One line shown under the choice. */
  blurb: string;
  /** Starter record types (a pack slug) or null when nothing fits. */
  pack: string | null;
  modules: SetupModules;
  defaults: BusinessDefaults;
  /** Menu links that lead the menu, in order. Empty means the menu stays as it is. */
  menu: string[];
  home: HomeLayout;
}

const act = (icon: QuickIcon, label: string, text: string, href: string): HomeAction => ({ icon, label, text, href });

/** The Home layout every workspace had before types existed. */
export const DEFAULT_HOME_LAYOUT: HomeLayout = {
  primary: { href: "/billing?new=quote", label: "New quote", icon: "quote" },
  quickActions: [
    act("quote", "New quote", "Price a job and send it for e-signature.", "/billing?new=quote"),
    act("contact", "New contact", "Add a customer, lead or supplier.", "/crm?new=contact"),
    act("ticket", "New ticket", "Log a support request by hand.", "/helpdesk?new=ticket"),
    act("timer", "Start timer", "Track time against a job.", "/finance?timer=start"),
  ],
  kpiOrder: [],
};

const mods = (m: Partial<SetupModules>): SetupModules => ({ booking: false, invoicing: true, helpdesk: false, inventory: false, voice_mail: false, ...m });
const defs = (d: Partial<BusinessDefaults>): BusinessDefaults => ({ booking: false, till: false, stock: false, jobs: false, memberships: false, ...d });

export const BUSINESS_TYPES: Record<BusinessTypeId, BusinessType> = {
  retail: {
    id: "retail",
    label: "Retail shop",
    blurb: "You sell products at a counter, online or both.",
    pack: "retail",
    modules: mods({ inventory: true }),
    defaults: defs({ till: true, stock: true }),
    menu: ["/pos", "/inventory", "/orders", "/procurement", "/crm", "/billing", "/engagement", "/marketing", "/shipping", "/reputation", "/books"],
    home: {
      primary: { href: "/pos", label: "New sale", icon: "sale" },
      quickActions: [
        act("sale", "New sale", "Ring up a customer at the till.", "/pos"),
        act("product", "Add a product", "Put an item and its stock on the shelf.", "/inventory"),
        act("reorder", "Reorder stock", "See what is running low and order it.", "/procurement?tab=reorder"),
        act("contact", "New contact", "Add a customer or supplier.", "/crm?new=contact"),
      ],
      kpiOrder: ["takings", "revenue", "quotes", "tasks"],
    },
  },
  restaurant: {
    id: "restaurant",
    label: "Restaurant or cafe",
    blurb: "You serve food and drink, with tables, a till and suppliers.",
    pack: "restaurant",
    modules: mods({ booking: true, inventory: true }),
    defaults: defs({ booking: true, till: true, stock: true }),
    menu: ["/restaurant", "/pos", "/calendar", "/inventory", "/procurement", "/workforce", "/time-clock", "/orders", "/reputation", "/engagement", "/billing", "/books"],
    home: {
      primary: { href: "/pos", label: "Open the till", icon: "sale" },
      quickActions: [
        act("sale", "Open the till", "Take payment for a table or a takeaway.", "/pos"),
        act("booking", "Bookings", "See today's tables and add a booking.", "/calendar"),
        act("reorder", "Reorder stock", "See what is running low and order it.", "/procurement?tab=reorder"),
        act("staff", "Staff rota", "Plan who is working this week.", "/workforce"),
      ],
      kpiOrder: ["takings", "bookings", "revenue", "tasks"],
    },
  },
  salon: {
    id: "salon",
    label: "Salon or beauty",
    blurb: "You book clients in for appointments and sell a few products.",
    pack: "salon",
    modules: mods({ booking: true, inventory: true }),
    defaults: defs({ booking: true, till: true, stock: true, memberships: true }),
    menu: ["/calendar", "/pos", "/crm", "/memberships", "/engagement", "/marketing", "/messaging", "/inventory", "/workforce", "/reputation", "/billing", "/books"],
    home: {
      primary: { href: "/calendar", label: "New booking", icon: "booking" },
      quickActions: [
        act("booking", "New booking", "Book a client in.", "/calendar"),
        act("sale", "Take payment", "Ring up a client at the till.", "/pos"),
        act("contact", "New client", "Add a client and their details.", "/crm?new=contact"),
        act("membership", "Memberships", "Sell or renew a package.", "/memberships"),
      ],
      kpiOrder: ["bookings", "takings", "revenue", "tasks"],
    },
  },
  fitness: {
    id: "fitness",
    label: "Fitness or studio",
    blurb: "You run classes, sessions or memberships.",
    pack: "fitness",
    modules: mods({ booking: true }),
    defaults: defs({ booking: true, memberships: true }),
    menu: ["/calendar", "/memberships", "/crm", "/engagement", "/marketing", "/messaging", "/pos", "/workforce", "/events", "/reputation", "/billing", "/books"],
    home: {
      primary: { href: "/calendar", label: "New booking", icon: "booking" },
      quickActions: [
        act("booking", "Classes and bookings", "See today's classes and who is coming.", "/calendar"),
        act("membership", "Memberships", "Sell, renew or pause a membership.", "/memberships"),
        act("contact", "New member", "Add someone who just joined.", "/crm?new=contact"),
        act("sale", "Take payment", "Ring up a drop-in or a product.", "/pos"),
      ],
      kpiOrder: ["bookings", "revenue", "takings", "tasks"],
    },
  },
  trades: {
    id: "trades",
    label: "Construction and trades",
    blurb: "You quote and do jobs on customers' sites.",
    pack: "trades",
    modules: mods({ inventory: true }),
    defaults: defs({ jobs: true, stock: true }),
    menu: ["/dispatch", "/billing", "/crm", "/leads", "/projects", "/calendar", "/inventory", "/procurement", "/time-clock", "/finance", "/spend", "/contracts", "/books"],
    home: {
      primary: { href: "/billing?new=quote", label: "New quote", icon: "quote" },
      quickActions: [
        act("quote", "New quote", "Price a job and send it for e-signature.", "/billing?new=quote"),
        act("job", "Jobs and dispatch", "See who is on which site today.", "/dispatch"),
        act("contact", "New customer", "Add a customer or enquiry.", "/crm?new=contact"),
        act("timer", "Start timer", "Track time against a job.", "/finance?timer=start"),
      ],
      kpiOrder: ["quotes", "revenue", "tasks", "bookings"],
    },
  },
  events: {
    id: "events",
    label: "Events",
    blurb: "You plan and run events for clients, or sell tickets.",
    pack: "events",
    modules: mods({ booking: true }),
    defaults: defs({ booking: true }),
    menu: ["/events", "/crm", "/leads", "/billing", "/calendar", "/projects", "/tasks", "/contracts", "/marketing", "/workforce", "/procurement", "/books"],
    home: {
      primary: { href: "/events", label: "Events", icon: "event" },
      quickActions: [
        act("event", "Events", "Plan an event or check ticket sales.", "/events"),
        act("quote", "New quote", "Price an event and send it for e-signature.", "/billing?new=quote"),
        act("contact", "New contact", "Add a client or enquiry.", "/crm?new=contact"),
        act("staff", "Staff rota", "Plan who is working the event.", "/workforce"),
      ],
      kpiOrder: ["quotes", "revenue", "bookings", "tasks"],
    },
  },
  school: {
    id: "school",
    label: "School or training",
    blurb: "You teach classes or courses and enrol students.",
    pack: "education",
    modules: mods({ booking: true }),
    defaults: defs({ booking: true, memberships: true }),
    menu: ["/calendar", "/learning", "/crm", "/messaging", "/memberships", "/billing", "/events", "/knowledge", "/workforce", "/marketing", "/books"],
    home: {
      primary: { href: "/calendar", label: "Classes", icon: "booking" },
      quickActions: [
        act("booking", "Classes and enrolments", "See today's classes and who is enrolled.", "/calendar"),
        act("job", "Courses", "Build a course and follow students' progress.", "/learning"),
        act("contact", "New student or parent", "Add someone and their contact details.", "/crm?new=contact"),
        act("quote", "New invoice or quote", "Bill fees or price a course.", "/billing?new=quote"),
      ],
      kpiOrder: ["bookings", "revenue", "tasks", "quotes"],
    },
  },
  nonprofit: {
    id: "nonprofit",
    label: "Charity or nonprofit",
    blurb: "You raise money, run events and look after supporters.",
    pack: "nonprofit",
    modules: mods({}),
    defaults: defs({ memberships: true }),
    menu: ["/fundraising", "/crm", "/events", "/memberships", "/marketing", "/engagement", "/messaging", "/workforce", "/billing", "/reports", "/books"],
    home: {
      primary: { href: "/fundraising", label: "Fundraising", icon: "membership" },
      quickActions: [
        act("membership", "Donations and appeals", "See gifts, run an appeal or record a donation.", "/fundraising"),
        act("contact", "New supporter", "Add a donor, member or volunteer.", "/crm?new=contact"),
        act("event", "Events", "Plan an event or check ticket sales.", "/events"),
        act("staff", "Volunteers and staff", "Plan who is helping this week.", "/workforce"),
      ],
      kpiOrder: ["revenue", "tasks", "bookings", "takings"],
    },
  },
  other: {
    id: "other",
    label: "Something else",
    blurb: "None of these fit. You keep the full menu and set things up your way.",
    pack: null,
    modules: mods({}),
    defaults: defs({}),
    menu: [],
    home: DEFAULT_HOME_LAYOUT,
  },
};

export const BUSINESS_TYPE_LIST: BusinessType[] = BUSINESS_TYPE_IDS.map((id) => BUSINESS_TYPES[id]);

export function getBusinessType(id: unknown): BusinessType | null {
  return isBusinessTypeId(id) ? BUSINESS_TYPES[id] : null;
}

/** Home for a type, or the layout everyone had before types existed. */
export function homeLayoutFor(id: unknown): HomeLayout {
  return getBusinessType(id)?.home ?? DEFAULT_HOME_LAYOUT;
}

/** Put the key numbers a type cares about first; anything else keeps its order after them. */
export function orderKpis<T extends { key: string }>(kpis: ReadonlyArray<T>, order: ReadonlyArray<string>): T[] {
  const rank = (k: string) => {
    const i = order.indexOf(k);
    return i === -1 ? order.length : i;
  };
  return kpis.map((k, i) => ({ k, i })).sort((a, b) => rank(a.k.key) - rank(b.k.key) || a.i - b.i).map((x) => x.k);
}

/** Setup choices a type starts with: the record pack (when the owner has not picked one) and the modules. */
export function setupDefaultsFor(id: unknown): { pack: string | null; modules: SetupModules } | null {
  const t = getBusinessType(id);
  return t ? { pack: t.pack, modules: { ...t.modules } } : null;
}
