"use client";

import { AlertTriangle, Ban, Copy, CalendarX, Receipt, TrendingUp } from "lucide-react";
import { Pill, type Tone } from "@/components/ui/pill";
import type { ClaimStatus, Violation } from "@/lib/spend/types";

/** Client bits shared by the /spend tabs and crew mode. */

export const CLAIM_TONE: Record<ClaimStatus, Tone> = { draft: "neutral", submitted: "info", approved: "success", rejected: "danger", paid: "accent" };
export const CLAIM_LABEL: Record<ClaimStatus, string> = { draft: "Draft", submitted: "Waiting for approval", approved: "Approved", rejected: "Rejected", paid: "Paid" };
export const STAGE_LABEL: Record<string, string> = { manager: "Manager", escalation: "Escalation", finance: "Finance" };

const VIOLATION_ICON: Record<Violation["code"], typeof AlertTriangle> = {
  over_limit_claim: TrendingUp,
  over_limit_day: TrendingUp,
  over_limit_month: TrendingUp,
  missing_receipt: Receipt,
  weekend: CalendarX,
  duplicate: Copy,
  disallowed_category: Ban,
};
const VIOLATION_SHORT: Record<Violation["code"], string> = {
  over_limit_claim: "Over claim limit",
  over_limit_day: "Over daily limit",
  over_limit_month: "Over monthly limit",
  missing_receipt: "No receipt",
  weekend: "Weekend",
  duplicate: "Possible duplicate",
  disallowed_category: "Not allowed",
};

export function ViolationPills({ violations, className }: { violations: Violation[]; className?: string }) {
  if (violations.length === 0) return null;
  return (
    <ul className={className ?? "mt-1 flex flex-wrap gap-1"} aria-label="Policy flags">
      {violations.map((v) => {
        const Icon = VIOLATION_ICON[v.code] ?? AlertTriangle;
        return (
          <li key={v.code}>
            <Pill tone={v.severity === "block" ? "danger" : "warning"} title={v.message}>
              <Icon className="h-3 w-3" aria-hidden />
              {VIOLATION_SHORT[v.code] ?? v.code}
              <span className="sr-only">: {v.message}</span>
            </Pill>
          </li>
        );
      })}
    </ul>
  );
}

/** "12.50" → 1250 (empty/invalid → null). */
export function parseMoneyInput(v: string): number | null {
  const s = v.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(s)) return null;
  return Math.round(Number(s) * 100);
}

export function minorToInput(minor: number | null | undefined): string {
  return minor === null || minor === undefined ? "" : (minor / 100).toFixed(2);
}

export function todayYmd(): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

/** Upload a receipt (multipart) and return the JSON body or throw a readable error. */
export async function postForm<T>(path: string, form: FormData): Promise<T> {
  const res = await fetch(path, { method: "POST", body: form });
  const data = (await res.json().catch(() => null)) as (T & { detail?: unknown; error?: string }) | null;
  if (!res.ok) throw new Error(typeof data?.detail === "string" ? data.detail : data?.error ?? `Upload failed (${res.status})`);
  return data as T;
}
