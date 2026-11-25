import { ScanLine } from "lucide-react";
import { doorCounts, resolveDoorToken } from "@/lib/ticketing/checkin";
import { DoorApp } from "./door-app";

// Rendering mode: dynamic — token-scoped door console.
export const dynamic = "force-dynamic";

export default async function CheckinPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const door = await resolveDoorToken(token).catch(() => null);
  if (!door) {
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <ScanLine className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden />
        <h1 className="mt-4 text-xl font-semibold">Check-in link not valid</h1>
        <p className="mt-2 text-sm text-muted-foreground">It may have been revoked or expired. Ask the organiser for a new door link.</p>
      </div>
    );
  }
  const counts = await doorCounts(door.dataId, door.event.id);
  return <DoorApp token={token} title={door.event.title} gate={door.link.gate} label={door.link.label} cancelled={door.event.status === "cancelled"} initialCounts={counts} />;
}
