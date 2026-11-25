"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { posFetch } from "@/components/pos/api";
import type { Tone } from "@/components/ui/pill";
import type { FloorView } from "@/lib/restaurant/floor";
import type { MenuDTO } from "@/lib/restaurant/menu";
import type { HappyHour, ModifierGroup, RestaurantSettings, TableStatus } from "@/lib/restaurant/pure";

/** Shared client bits for the restaurant page (no server imports). */

export const rfetch = posFetch;
export type Notice = { tone: "success" | "error" | "warn" | "info"; text: string };
export type Notify = (n: Notice) => void;
export const errText = (e: unknown, fallback = "That did not work. Try again."): string => (e instanceof Error && e.message ? e.message : fallback);

export interface SettingsPayload {
  settings: RestaurantSettings;
  currency: string;
  timezone: string;
  org_slug: string | null;
  can_floor: boolean;
  can_setup: boolean;
  registers: Array<{ id: string; name: string; currency: string; rounding: { increment: number; mode: "nearest" | "up" | "down" } }>;
}

export interface MenuPayload {
  menus: MenuDTO[];
  groups: ModifierGroup[];
  happy_hours: HappyHour[];
  currency: string;
}

export const TABLE_LABEL: Record<TableStatus, string> = { free: "Free", reserved: "Reserved", seated: "Seated", ordered: "Ordered", bill: "Bill", cleaning: "Cleaning" };
export const TABLE_TONE: Record<TableStatus, Tone> = { free: "success", reserved: "violet", seated: "info", ordered: "accent", bill: "warning", cleaning: "neutral" };
export const RES_TONE: Record<string, Tone> = { pending_deposit: "warning", booked: "info", confirmed: "success", seated: "accent", completed: "neutral", cancelled: "neutral", no_show: "danger", expired: "neutral" };
export const label = (s: string): string => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export function timeIn(iso: string | null | undefined, timezone: string): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat(undefined, { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}
export function dateTimeIn(iso: string | null | undefined, timezone: string): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat(undefined, { timeZone: timezone, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
}
export function ymdIn(at: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}
export function minutesSince(iso: string | null, now: number): number {
  return iso ? Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000)) : 0;
}

/** The floor, polled while the page is visible. */
export function useFloor(): { floor: FloorView | null; error: string | null; reload: () => Promise<void> } {
  const [floor, setFloor] = useState<FloorView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const reload = useCallback(async () => {
    try {
      const f = await rfetch<FloorView>("/api/restaurant/floor");
      if (!live.current) return;
      setFloor(f);
      setError(null);
    } catch (e) {
      if (live.current) setError(errText(e, "Could not load the floor"));
    }
  }, []);
  useEffect(() => {
    live.current = true;
    void reload();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, 8_000);
    return () => {
      live.current = false;
      clearInterval(t);
    };
  }, [reload]);
  return { floor, error, reload };
}
