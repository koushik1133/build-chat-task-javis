"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { useFormat, useT } from "@/components/i18n/provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/components/ui/hooks";
import type { Tone } from "@/components/ui/pill";
import { majorToMinor } from "@/lib/money/minor";
import { cn } from "@/lib/utils";

/** Shared client bits for the fundraising page (no server imports). */

export type Notice = { tone: "success" | "error"; text: string };
export type Notify = (n: Notice) => void;

export const DONATION_TONE: Record<string, Tone> = { pending: "warning", succeeded: "success", failed: "danger", refunded: "neutral" };
export const CAMPAIGN_TONE: Record<string, Tone> = { draft: "neutral", active: "success", paused: "warning", ended: "info" };
export const RECURRING_TONE: Record<string, Tone> = { active: "success", past_due: "danger", paused: "warning", cancelled: "neutral", failed: "danger" };
export const PLEDGE_TONE: Record<string, Tone> = { open: "info", overdue: "danger", fulfilled: "success", cancelled: "neutral" };
export const SEGMENT_TONE: Record<string, Tone> = { champion: "violet", major: "accent", loyal: "success", recurring: "info", new: "info", promising: "neutral", at_risk: "warning", lapsed: "danger", one_time: "neutral" };

export const label = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Accessible progress bar with the raised / goal text beside it. */
export function ProgressBar({ total, goal, currency, pct, className, compact = false }: { total: number; goal: number; currency: string; pct: number | null; className?: string; compact?: boolean }) {
  const t = useT();
  const { money } = useFormat();
  const width = pct === null ? 0 : Math.max(2, Math.min(100, pct));
  return (
    <div className={cn("space-y-1", className)}>
      <div
        role="progressbar"
        aria-label={goal > 0 ? t("public.give.raisedOf", { amount: money(total, currency), goal: money(goal, currency) }) : t("public.give.raised", { amount: money(total, currency) })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? 0}
        className={cn("w-full overflow-hidden rounded-full bg-secondary", compact ? "h-1.5" : "h-2.5")}
      >
        <div className="h-full rounded-full bg-emerald-600 transition-[width] motion-reduce:transition-none" style={{ width: `${width}%` }} />
      </div>
      <p className="flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground tabular-nums">{money(total, currency)}</span>
        {goal > 0 && <span className="tabular-nums">{t("public.give.percentOf", { percent: pct ?? 0, goal: money(goal, currency) })}</span>}
      </p>
    </div>
  );
}

export interface PickedContact {
  id: string;
  full_name: string;
  email: string | null;
}

/** Search CRM contacts by name or email and pick one. */
export function ContactPicker({ value, onChange, id }: { value: PickedContact | null; onChange: (c: PickedContact | null) => void; id?: string }) {
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 250);
  const [results, setResults] = useState<PickedContact[]>([]);
  useEffect(() => {
    if (value || dq.trim().length < 2) {
      setResults([]);
      return;
    }
    let live = true;
    fetch(`/api/crm/contacts?q=${encodeURIComponent(dq.trim())}&limit=8`)
      .then((r) => r.json())
      .then((d: { contacts?: PickedContact[] }) => live && setResults(d.contacts ?? []))
      .catch(() => live && setResults([]));
    return () => {
      live = false;
    };
  }, [dq, value]);
  if (value) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm sm:min-h-0">
        <span className="min-w-0 truncate">
          <span className="font-medium">{value.full_name}</span> {value.email && <span className="text-muted-foreground">· {value.email}</span>}
        </span>
        <Button type="button" variant="ghost" size="icon-sm" touch aria-label="Clear donor" onClick={() => onChange(null)}>
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Input id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or email" aria-label="Search contacts" autoComplete="off" />
      {results.length > 0 && (
        <ul className="max-h-48 overflow-auto rounded-md border border-border" aria-label="Matching contacts">
          {results.map((c) => (
            <li key={c.id}>
              <button type="button" className="block min-h-11 w-full px-3 py-2 text-start text-sm hover:bg-secondary/60 focus-visible:bg-secondary/60 focus-visible:outline-none sm:min-h-0" onClick={() => onChange(c)}>
                <span className="font-medium">{c.full_name}</span> {c.email && <span className="text-muted-foreground">· {c.email}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Minor units of `currency` from a typed decimal ("12.5" → 1250 USD, "1200" → 1200 JPY). */
export function minorOf(v: string, currency: string): number {
  const n = Number(v.replace(/,/g, ""));
  return Number.isFinite(n) ? majorToMinor(n, currency.trim().toUpperCase()) : 0;
}
