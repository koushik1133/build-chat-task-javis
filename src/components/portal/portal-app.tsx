"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CalendarDays } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState, Skeleton } from "@/components/ui/feedback";
import { Tabs, type TabDef } from "@/components/ui/tabs";
import { useT } from "@/components/i18n/provider";
import { SupportTab } from "@/components/portal/support-tab";
import { PrivacyTab } from "@/components/portal/privacy-tab";
import { DocumentsTab } from "@/components/portal/documents-tab";
import { FilesTab } from "@/components/portal/files-tab";
import { OverviewTab } from "@/components/portal/overview-tab";
import { BookingsTab } from "@/components/portal/bookings-tab";
import { InvoicesTab } from "@/components/portal/invoices-tab";
import { RentalTab } from "@/components/portal/rental-tab";
import { OrdersTab } from "@/components/portal/orders-tab";
import { PaymentsTab } from "@/components/portal/payments-tab";
import { MembershipTab } from "@/components/portal/membership-tab";
import { ProjectsTab } from "@/components/portal/projects-tab";
import { MessagesTab } from "@/components/portal/messages-tab";
import { RewardsTab } from "@/components/portal/rewards-tab";
import { PORTAL_TAB_LABEL_KEYS, PORTAL_TABS, type PortalTabId } from "@/components/portal/portal-tabs";
import type { PortalData } from "@/lib/portal";

function PortalSkeleton() {
  const t = useT();
  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-8" aria-busy="true">
      <span className="sr-only" role="status">{t("public.portal.loading")}</span>
      <Skeleton className="h-4 w-32" />
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-11 w-full" />
      <div className="grid gap-4 sm:grid-cols-2">
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32 rounded-xl" />)}
      </div>
    </div>
  );
}

type LoadError = "invalid" | "failed";

/** Customer portal: one branded place per contact. Branding comes from the /p layout's CSS variables; the locale from the page's PublicI18n. */
export function PortalApp({ token }: { token: string }) {
  const t = useT();
  const [data, setData] = useState<PortalData | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  const [tab, setTab] = useState<PortalTabId>("overview");
  const [unread, setUnread] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/p/portal/${token}`);
      if (res.status === 404) {
        setError("invalid");
        return;
      }
      if (!res.ok) throw new Error("load_failed");
      const d = (await res.json()) as PortalData;
      setData(d);
      setUnread((u) => u ?? d.unreadMessages);
    } catch {
      setError("failed");
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);
  // Back from saving a card for a membership.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("setup") && q.get("sub")) setTab("memberships");
    // From the link in a support reply; the support tab opens that ticket.
    if (q.get("ticket")) setTab("support");
  }, []);

  const tabs = useMemo<TabDef<PortalTabId>[]>(
    () =>
      PORTAL_TABS.filter((id) => (id !== "rewards" || Boolean(data?.loyalty)) && (id !== "rental" || Boolean(data?.rental)) && (id !== "memberships" || (data?.memberships?.length ?? 0) > 0) && (id !== "payments" || Boolean(data?.hasPayments))).map((id) => ({
        id,
        label: t(PORTAL_TAB_LABEL_KEYS[id]),
        count:
          id === "messages" ? (unread && unread > 0 ? unread : undefined)
          : id === "bookings" && data && data.upcomingBookings.length > 0 ? data.upcomingBookings.length
          : id === "documents" && data && data.documents.length > 0 ? data.documents.length
          : undefined,
      })),
    [data, unread, t]
  );

  if (error) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16 text-center">
        <h1 className="sr-only">{t("public.portal.unavailableTitle")}</h1>
        <ErrorState
          message={t(error === "invalid" ? "public.portal.linkInvalid" : "public.portal.loadFailed")}
          onRetry={data === null && error !== "invalid" ? () => { setError(null); void load(); } : undefined}
        />
        <p className="mt-3 text-sm text-muted-foreground">{t("public.portal.freshLinkHint")}</p>
      </div>
    );
  }
  if (!data) return <PortalSkeleton />;

  return (
    <div className="mx-auto max-w-3xl space-y-5 px-4 py-8 sm:py-12">
      <header>
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{data.org.name}</p>
        <h1 className="mt-1 text-balance text-2xl font-semibold tracking-tight">{t("public.portal.hello", { name: data.contact.name })}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("public.portal.subtitle")}</p>
        {data.bookPath && (
          <Button asChild className="mt-4" touch><a href={data.bookPath}><CalendarDays className="h-4 w-4" aria-hidden /> {t("public.portal.bookATime")}</a></Button>
        )}
      </header>

      <Tabs id="portal" tabs={tabs} value={tab} onChange={setTab} label={t("public.portal.sectionsLabel")} className="sm:flex-wrap" />

      <div role="tabpanel" id={`portal-panel-${tab}`} aria-labelledby={`portal-tab-${tab}`} tabIndex={0} className="rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {tab === "overview" && <OverviewTab data={data} go={setTab} />}
        {tab === "bookings" && <BookingsTab data={data} token={token} onChanged={load} />}
        {tab === "invoices" && <InvoicesTab data={data} token={token} />}
        {tab === "rental" && <RentalTab token={token} />}
        {tab === "orders" && <OrdersTab data={data} token={token} />}
        {tab === "memberships" && <MembershipTab data={data} token={token} onChanged={load} />}
        {tab === "payments" && <PaymentsTab token={token} />}
        {tab === "projects" && <ProjectsTab data={data} />}
        {tab === "documents" && <DocumentsTab token={token} signLinks={data.documents} />}
        {tab === "files" && <FilesTab token={token} />}
        {tab === "support" && <SupportTab token={token} />}
        {tab === "messages" && <MessagesTab token={token} onRead={() => setUnread(0)} />}
        {tab === "rewards" && data.loyalty && <RewardsTab loyalty={data.loyalty} token={token} />}
        {tab === "privacy" && <PrivacyTab token={token} />}
      </div>
    </div>
  );
}
