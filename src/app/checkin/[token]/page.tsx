import { ScanLine } from "lucide-react";
import { getLayoutI18n } from "@/lib/i18n/document";
import { doorCounts, resolveDoorToken } from "@/lib/ticketing/checkin";
import { DoorApp } from "./door-app";

// Rendering mode: dynamic — token-scoped door console.
export const dynamic = "force-dynamic";

export default async function CheckinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const door = await resolveDoorToken(token).catch(() => null);
  if (!door) {
    const { t } = await getLayoutI18n();
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <ScanLine className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden />
        <h1 className="mt-4 text-xl font-semibold">{t("public.checkin.invalidTitle")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t("public.checkin.invalidText")}</p>
      </div>
    );
  }
  const counts = await doorCounts(door.dataId, door.event.id);
  return <DoorApp token={token} title={door.event.title} gate={door.link.gate} label={door.link.label} cancelled={door.event.status === "cancelled"} initialCounts={counts} />;
}
