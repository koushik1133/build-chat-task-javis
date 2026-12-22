"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { UtensilsCrossed } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { FloorTab } from "./floor-tab";
import { MenuTab } from "./menu-tab";
import { OrdersTab } from "./orders-tab";
import { ReportsTab } from "./reports-tab";
import { ReservationsTab } from "./reservations-tab";
import { errText, rfetch, useFloor, type MenuPayload, type Notice, type SettingsPayload } from "./shared";

const TABS = ["floor", "reservations", "menu", "orders", "reports"] as const;
type Tab = (typeof TABS)[number];

export function RestaurantApp() {
  return (
    <Suspense fallback={<PageContainer wide title="Restaurant"><Loading label="Loading restaurant…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const raw = useSearchParams().get("tab");
  const tab: Tab = TABS.find((t) => t === raw) ?? "floor";
  const setTab = (t: Tab) => router.replace(t === "floor" ? "/restaurant" : `/restaurant?tab=${t}`);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [openRules, setOpenRules] = useState(false);
  const rulesClosed = useCallback(() => setOpenRules(false), []);
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [menu, setMenu] = useState<MenuPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { floor, error: floorError, reload } = useFloor();

  const loadSettings = useCallback(async () => {
    try {
      setSettings(await rfetch<SettingsPayload>("/api/restaurant/settings"));
      setError(null);
    } catch (e) {
      setError(errText(e));
    }
  }, []);
  const loadMenu = useCallback(async () => {
    try {
      setMenu(await rfetch<MenuPayload>("/api/restaurant/menu"));
    } catch (e) {
      setNotice({ tone: "error", text: errText(e, "Could not load the menu") });
    }
  }, []);
  useEffect(() => {
    void loadSettings();
    void loadMenu();
  }, [loadSettings, loadMenu]);

  const canFloor = settings?.can_floor === true;
  const canSetup = settings?.can_setup === true;
  const upcoming = floor?.reservations.filter((r) => r.status === "booked" || r.status === "confirmed").length;
  const away = floor?.tabs.filter((t) => t.kind !== "dine_in").length;
  return (
    <PageContainer wide title="Restaurant" description="Tables, reservations, orders and the kitchen." icon={<UtensilsCrossed className="h-5 w-5" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>}
      {settings && !settings.settings.register_id && (
        <Banner tone="warn">
          <span className="flex flex-wrap items-center gap-2">
            {canSetup ? "Choose which till takes restaurant payments." : "Ask the owner to choose which till takes restaurant payments."}
            {canSetup && <Button size="sm" variant="outline" touch onClick={() => { setOpenRules(true); setTab("reservations"); }}>Choose a till</Button>}
          </span>
        </Banner>
      )}
      <div className="mb-4 overflow-x-auto">
        <Tabs id="rest-tabs" label="Restaurant" value={tab} onChange={setTab} className="w-fit" tabs={[{ id: "floor", label: "Floor", count: floor?.guest_orders.length || undefined }, { id: "reservations", label: "Reservations", count: upcoming || undefined }, { id: "menu", label: "Menu" }, { id: "orders", label: "Orders", count: away || undefined }, { id: "reports", label: "Reports" }]} />
      </div>
      {error ? <ErrorState message={error} onRetry={() => void loadSettings()} /> : !settings ? <Loading label="Loading restaurant…" /> : (
        <TabPanel id="rest-tabs" value={tab}>
          {tab === "floor" && <FloorTab floor={floor} error={floorError} reload={reload} settings={settings} menu={menu} canFloor={canFloor} canSetup={canSetup} notify={setNotice} />}
          {tab === "reservations" && <ReservationsTab settings={settings} tables={floor?.tables ?? []} canFloor={canFloor} canSetup={canSetup} notify={setNotice} onChanged={reload} onSettings={loadSettings} openRules={openRules} onRulesClosed={rulesClosed} />}
          {tab === "menu" && <MenuTab menu={menu} reload={loadMenu} canFloor={canFloor} canSetup={canSetup} notify={setNotice} />}
          {tab === "orders" && <OrdersTab floor={floor} reload={reload} settings={settings} menu={menu} canFloor={canFloor} canSetup={canSetup} notify={setNotice} />}
          {tab === "reports" && <ReportsTab />}
        </TabPanel>
      )}
    </PageContainer>
  );
}
