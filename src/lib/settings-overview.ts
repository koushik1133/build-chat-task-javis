/** What the Settings page lists: every settings screen, in plain words, and only those the role can open. Pure. */
import { NAV_AREA_BY_HREF } from "@/lib/app-nav";
import type { Area } from "@/lib/auth/roles";
import { areaForHref } from "@/lib/search/pages";

export interface SettingsLink {
  href: string;
  label: string;
  text: string;
}

export interface SettingsGroup {
  title: string;
  links: SettingsLink[];
}

const link = (slug: string, label: string, text: string): SettingsLink => ({ href: `/settings/${slug}`, label, text });

export const SETTINGS_GROUPS: SettingsGroup[] = [
  {
    title: "Your business",
    links: [
      link("business", "Business details", "What you do and where. AI Studio writes from this."),
      link("branding", "Branding", "Name, logo, colours, contact email, currency and time zone."),
      link("team", "Team", "Invite people and choose what each role can do."),
      link("plan", "Plan & usage", "Your plan and how much of it you are using."),
    ],
  },
  {
    title: "Money",
    links: [
      link("payments", "Payments", "Take card payments from customers."),
      link("accounting", "Accounting", "Send invoices and payments to QuickBooks or Xero."),
    ],
  },
  {
    title: "Talking to customers",
    links: [
      link("integrations", "Connections", "Connect Slack, email and text messages."),
      link("mail", "Email Inbox", "Bring customer email into Messages."),
      link("calendar-sync", "Calendar sync", "Keep bookings in step with Google or Outlook."),
      link("widgets", "Website widgets", "Add chat, a form, booking and help to your website."),
      link("chat-apps", "Chat apps", "Send alerts to Slack, Teams or Discord."),
      link("outbox", "Outbox", "Every message sent for you, and whether it arrived."),
    ],
  },
  {
    title: "Your account and safety",
    links: [
      link("notifications", "Notifications", "Choose what you are told about, and how."),
      link("security", "Security", "Two step sign-in and the devices you are signed in on."),
      link("sso", "Company sign-in", "Let your team sign in with their work account."),
      link("privacy", "Privacy & data", "Consent, data requests and how long you keep records."),
      link("audit", "Audit Log", "Who changed what, and when."),
    ],
  },
  {
    title: "Data and AI",
    links: [
      link("ai", "AI Settings", "What AI may spend each month."),
      link("import", "Import & Export", "Bring in a spreadsheet, or take your lists out."),
      link("snapshots", "Snapshots & backup", "Save your setup and use it again."),
    ],
  },
  {
    title: "For developers",
    links: [
      link("api-keys", "API Keys", "Let other software read and change your data."),
      link("webhooks", "Webhooks", "Tell other software when something happens."),
      link("developers", "Developers", "Guides for building your own connections."),
      link("system", "System health", "Whether everything is running, and recent errors."),
    ],
  },
];

/** The same rule as the menu: a page the role cannot view is not listed. */
export function settingsFor(can: (area: Area) => boolean): SettingsGroup[] {
  return SETTINGS_GROUPS.map((g) => ({
    ...g,
    links: g.links.filter((l) => {
      const area = NAV_AREA_BY_HREF[l.href] ?? areaForHref(l.href);
      return !area || can(area);
    }),
  })).filter((g) => g.links.length > 0);
}
