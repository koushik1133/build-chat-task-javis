import type { LucideIcon } from "lucide-react";
import {
  Boxes,
  MessageSquare,
  FileText,
  ListTodo,
  Wand2,
  BarChart2,
  Briefcase,
  Bot,
  Zap,
  Kanban,
  Users,
  Network,
  Share2,
  Building2,
  Heart,
  GraduationCap,
  Scale,
  DollarSign,
  Home,
  ShoppingBag,
  HandHeart,
  Rocket,
  Globe,
  Lightbulb,
  Megaphone,
  CheckSquare,
  Gauge,
  KeyRound,
  ScrollText,
  Inbox,
  CalendarDays,
  Receipt,
  Package,
  Wallet,
  PieChart,
  LifeBuoy,
  BookOpen,
  Palette,
  Upload,
  BellRing,
  TrendingUp,
  Store,
  PhoneOutgoing,
  Webhook,
  Code2,
  Mail,
  ShieldCheck,
  Landmark,
  Fingerprint,
  Activity,
  LayoutDashboard,
  MessageSquareCode,
  Truck,
  CalendarClock,
  FileSignature,
  FolderKanban,
  ShoppingCart,
  Send,
  MessageCircle,
  DatabaseBackup,
  MailOpen,
  Layers,
  IdCard,
  HeartHandshake,
  PackageCheck,
  ScanLine,
  UserPlus,
  Factory,
  HardDrive,
  BookMarked,
  Ticket,
  Handshake,
  UtensilsCrossed,
  Star,
  Clock,
  CreditCard,
} from "lucide-react";
import { Github } from "@/components/brand-icons";

import type { Area } from "@/lib/auth/roles";

export type AppNavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  group?: string;
  /** The permission area that opens this page. The menu leaves the link out for a role that cannot view it. */
  area?: Area;
};

export const APP_NAV_TOP: AppNavItem[] = [
  { href: "/home", label: "Home", icon: LayoutDashboard },
  { href: "/inbox", label: "Inbox", icon: MailOpen },
  { href: "/chat", label: "Chat", icon: MessageSquare },
  { href: "/files", label: "Files", icon: FileText },
  { href: "/github", label: "GitHub", icon: Github },
];

/** A titled block of nav links. Groups render in array order. */
export type AppNavGroup = {
  /** Heading shown above the block. */
  title: string;
  items: AppNavItem[];
};

/**
 * The sidebar's static groups, in render order.
 *
 * The CHANNELS group is NOT here — it is built at runtime from the signed-in
 * user's connected accounts (see src/lib/nav/channel-nav.ts) and injected by
 * the sidebar, so it grows as channels are connected.
 */
const NAV_GROUPS_RAW: AppNavGroup[] = [
  {
    title: "Create & Publish",
    items: [
      { href: "/social", label: "Social Media", icon: Share2 },
      { href: "/build", label: "AI Studio", icon: Wand2 },
    ],
  },
  {
    title: "Engage",
    items: [
      { href: "/messaging", label: "Messages", icon: MessageSquare },
      { href: "/leads", label: "Lead Inbox", icon: Users },
      { href: "/crm", label: "CRM", icon: Globe },
      { href: "/sales", label: "Sales", icon: Handshake },
      { href: "/calendar", label: "Calendar", icon: CalendarDays },
      { href: "/dispatch", label: "Dispatch", icon: Truck },
      { href: "/events", label: "Events", icon: Ticket },
      { href: "/learning", label: "Learning", icon: GraduationCap },
      { href: "/fundraising", label: "Fundraising", icon: HandHeart },
      { href: "/helpdesk", label: "Helpdesk", icon: LifeBuoy },
      { href: "/knowledge", label: "Knowledge Base", icon: BookOpen },
      { href: "/documents", label: "Documents", icon: FileSignature },
      { href: "/marketing", label: "Marketing", icon: Send },
      { href: "/memberships", label: "Memberships", icon: IdCard },
      { href: "/engagement", label: "Loyalty & feedback", icon: HeartHandshake },
      { href: "/reputation", label: "Reputation", icon: Star },
    ],
  },
  {
    title: "Grow",
    items: [
      { href: "/ads", label: "Ads · Meta + Google", icon: Megaphone },
      { href: "/analytics", label: "Data Analysis", icon: BarChart2 },
      { href: "/strategy", label: "Strategy Hub", icon: Briefcase },
    ],
  },
  {
    title: "Operate",
    items: [
      { href: "/agency", label: "Agency Command", icon: Building2 },
      { href: "/agency/clients", label: "Client Workspaces", icon: Building2 },
      { href: "/production", label: "Production", icon: Kanban },
      { href: "/tasks", label: "Tasks", icon: ListTodo },
      { href: "/inventory", label: "Inventory", icon: Package },
      { href: "/procurement", label: "Procurement", icon: Truck },
      { href: "/manufacturing", label: "Manufacturing", icon: Factory },
      { href: "/assets", label: "Assets", icon: HardDrive },
      { href: "/property", label: "Property", icon: KeyRound },
      { href: "/workforce", label: "Workforce", icon: CalendarClock },
      { href: "/time-clock", label: "Time clock", icon: Clock },
      { href: "/recruiting", label: "Recruiting", icon: UserPlus },
      { href: "/people", label: "People", icon: Users },
      { href: "/contracts", label: "Contracts", icon: FileSignature },
      { href: "/shipping", label: "Shipping & returns", icon: PackageCheck },
      { href: "/projects", label: "Projects", icon: FolderKanban },
      { href: "/orders", label: "Orders & storefront", icon: ShoppingCart },
      { href: "/pos", label: "Point of sale", icon: ScanLine },
      { href: "/restaurant", label: "Restaurant", icon: UtensilsCrossed },
    ],
  },
  {
    title: "Money",
    items: [
      { href: "/billing", label: "Billing", icon: Receipt },
      { href: "/settings/payments", label: "Payments", icon: CreditCard },
      { href: "/finance", label: "Finance", icon: Wallet },
      { href: "/spend", label: "Expenses", icon: Receipt },
      { href: "/books", label: "Books", icon: BookMarked },
      { href: "/tax", label: "Tax & compliance", icon: Scale },
      { href: "/reports", label: "Reports", icon: PieChart },
      { href: "/insights", label: "Insights", icon: TrendingUp },
    ],
  },
  {
    title: "Automate",
    items: [
      { href: "/agents", label: "AI Agents", icon: Bot },
      { href: "/agents/swarms", label: "Agent teams", icon: Network },
      { href: "/automations", label: "Automations", icon: Zap },
      { href: "/marketplace", label: "Marketplace", icon: Store },
      { href: "/voice", label: "Voice Campaigns", icon: PhoneOutgoing },
      { href: "/approvals", label: "Approvals", icon: CheckSquare },
    ],
  },
  {
    title: "Domain Hubs",
    items: [
      { href: "/r", label: "Records", icon: Boxes },
      { href: "/domains/healthcare", label: "Healthcare Hub", icon: Heart },
      { href: "/domains/education", label: "Education Hub", icon: GraduationCap },
      { href: "/domains/legal", label: "Legal Hub", icon: Scale },
      { href: "/domains/finance", label: "Finance Hub", icon: DollarSign },
      { href: "/domains/realestate", label: "Real Estate Hub", icon: Home },
      { href: "/domains/ecommerce", label: "E-commerce Hub", icon: ShoppingBag },
      { href: "/domains/nonprofit", label: "Non-profit Hub", icon: HandHeart },
      { href: "/domains/business", label: "Startup Hub", icon: Rocket },
      { href: "/domains/request", label: "Request Domain", icon: Lightbulb },
    ],
  },
  {
    title: "Settings",
    items: [
      { href: "/settings/business", label: "Business details", icon: Building2 },
      { href: "/settings/ai", label: "AI Settings", icon: Gauge },
      { href: "/settings/team", label: "Team", icon: Users },
      { href: "/settings/audit", label: "Audit Log", icon: ScrollText },
      { href: "/settings/outbox", label: "Outbox", icon: Inbox },
      { href: "/settings/api-keys", label: "API Keys", icon: KeyRound },
      { href: "/settings/webhooks", label: "Webhooks", icon: Webhook },
      { href: "/settings/calendar-sync", label: "Calendar sync", icon: CalendarClock },
      { href: "/settings/chat-apps", label: "Chat apps", icon: MessageCircle },
      { href: "/settings/snapshots", label: "Snapshots & backup", icon: DatabaseBackup },
      { href: "/settings/plan", label: "Plan & usage", icon: Layers },
      { href: "/settings/widgets", label: "Website widgets", icon: MessageSquareCode },
      { href: "/settings/developers", label: "Developers", icon: Code2 },
      { href: "/settings/mail", label: "Email Inbox", icon: Mail },
      { href: "/settings/sso", label: "Company sign-in", icon: ShieldCheck },
      { href: "/settings/accounting", label: "Accounting", icon: Landmark },
      { href: "/settings/privacy", label: "Privacy & data", icon: Fingerprint },
      { href: "/settings/security", label: "Security", icon: ShieldCheck },
      { href: "/settings/system", label: "System health", icon: Activity },
      { href: "/settings/branding", label: "Branding", icon: Palette },
      { href: "/settings/import", label: "Import & Export", icon: Upload },
      { href: "/settings/notifications", label: "Notifications", icon: BellRing },
    ],
  },
];

/**
 * Page → the area its data comes from, only where that is certain. A role that cannot view the area does not see the
 * link (the page itself is still protected by its own routes). Links not listed here are always shown.
 */
export const NAV_AREA_BY_HREF: Readonly<Record<string, Area>> = {
  "/social": "social",
  "/messaging": "messaging",
  "/leads": "leads",
  "/crm": "crm",
  "/sales": "crm",
  "/calendar": "calendar",
  "/helpdesk": "helpdesk",
  "/knowledge": "knowledge",
  "/ads": "ads",
  "/analytics": "reports",
  "/production": "production",
  "/tasks": "tasks",
  "/projects": "tasks",
  "/inventory": "billing",
  "/procurement": "billing",
  "/orders": "billing",
  "/pos": "pos",
  "/billing": "billing",
  "/spend": "billing",
  "/tax": "billing",
  "/books": "books",
  "/reports": "reports",
  "/workforce": "team",
  "/recruiting": "team",
  "/agency/clients": "settings",
  "/settings/payments": "settings",
  "/agents": "agents",
  "/agents/swarms": "agents",
  "/automations": "agents",
  "/approvals": "agents",
  "/settings/team": "team",
  "/settings/business": "settings",
  "/settings/ai": "settings",
  "/settings/audit": "settings",
  "/settings/outbox": "settings",
  "/settings/api-keys": "settings",
  "/settings/webhooks": "settings",
  "/settings/calendar-sync": "settings",
  "/settings/chat-apps": "settings",
  "/settings/snapshots": "settings",
  "/settings/plan": "settings",
  "/settings/widgets": "sites",
  "/settings/developers": "settings",
  "/settings/mail": "settings",
  "/settings/sso": "settings",
  "/settings/accounting": "settings",
  "/settings/privacy": "settings",
  "/settings/system": "settings",
  "/settings/branding": "settings",
  "/settings/import": "settings",
};

export const NAV_GROUPS: AppNavGroup[] = NAV_GROUPS_RAW.map((g) => ({
  ...g,
  items: g.items.map((i) => (NAV_AREA_BY_HREF[i.href] ? { ...i, area: NAV_AREA_BY_HREF[i.href] } : i)),
}));

export const APP_NAV: AppNavItem[] = [
  ...APP_NAV_TOP,
  ...NAV_GROUPS.flatMap((g) => g.items),
];
