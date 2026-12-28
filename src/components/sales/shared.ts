"use client";

import { formatMoney } from "@/lib/i18n/format";
import type { PipelineDTO } from "@/lib/sales/types";
import type { SalesMember } from "@/lib/sales/refs";

export type Notice = { tone: "success" | "error"; text: string };

export interface SalesMeta {
  pipelines: PipelineDTO[];
  members: SalesMember[];
  currency: string;
  org_slug: string;
  user_id: string;
  booking_types: Array<{ slug: string; name: string }>;
  sequences: Array<{ id: string; name: string }>;
  can: { edit: boolean; quote: boolean; commissions: boolean };
}

export const money = (minor: number, currency: string) => formatMoney(minor, currency, typeof navigator === "undefined" ? "en-US" : navigator.language);

export function memberName(meta: Pick<SalesMeta, "members">, id: string | null | undefined): string {
  if (!id) return "No owner";
  return meta.members.find((m) => m.user_id === id)?.label ?? "Former member";
}

export function errorText(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

export function monthLabel(key: string): string {
  if (key === "overdue") return "Overdue";
  if (key === "undated") return "No close date";
  const d = new Date(`${key}-01T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? key : d.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
}

export function totalsText(totals: Record<string, number>): string {
  const parts = Object.entries(totals).map(([c, v]) => money(v, c));
  return parts.length ? parts.join(" + ") : "0";
}
