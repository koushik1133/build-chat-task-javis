import type { TVars } from "@/lib/i18n/core";
import type { MessageKey } from "@/lib/i18n";
import type { EventDTO } from "@/lib/ticketing/pure";

type T = (key: MessageKey, vars?: TVars) => string;

/** Where an event happens, in the visitor's language (mirrors `eventLocationText`). */
export function eventPlace(t: T, e: Pick<EventDTO, "location_kind" | "venue_name" | "venue_address">): string {
  if (e.location_kind === "online") return t("public.events.locationOnline");
  const place = [e.venue_name, e.venue_address].filter(Boolean).join(", ");
  if (e.location_kind === "hybrid") return place ? t("public.events.locationHybrid", { place }) : t("public.events.locationHybridNoPlace");
  return place || t("public.events.locationTba");
}
