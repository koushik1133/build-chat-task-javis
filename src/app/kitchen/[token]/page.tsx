import { ChefHat } from "lucide-react";
import { getLayoutI18n } from "@/lib/i18n/document";
import { resolveKitchen } from "@/lib/restaurant/kitchen";
import { KitchenScreen } from "./kitchen-screen";

// Rendering mode: dynamic (link scoped). Tickets are loaded by the client once the PIN, if any, is right.
export const dynamic = "force-dynamic";

export default async function KitchenPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const k = await resolveKitchen(token).catch(() => null);
  if (!k) {
    const { t } = await getLayoutI18n();
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <ChefHat className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden />
        <h1 className="mt-4 text-xl font-semibold">{t("public.kitchen.invalidTitle")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t("public.kitchen.invalidText")}</p>
      </div>
    );
  }
  return <KitchenScreen token={token} name={k.name} needsPin={k.needsPin} />;
}
