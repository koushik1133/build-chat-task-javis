"use client";

import { useEffect, useState } from "react";
import { api } from "@/components/finance/shared";
import { StatusPill } from "@/components/ui/pill";
import { CONTRACT_STATUS_LABELS, CONTRACT_STATUS_TONE, type ContractStatus } from "@/lib/contracts/types";

/** Client-side helpers shared by the contracts page components (no DB imports). */

export type Notice = { tone: "success" | "error"; text: string };
export type Notify = (n: Notice) => void;

export interface Member {
  user_id: string;
  email: string | null;
  role: string;
}

export function errText(e: unknown, fallback = "Something went wrong"): string {
  return e instanceof Error ? e.message : fallback;
}

export function ContractStatusPill({ status }: { status: ContractStatus }) {
  return <StatusPill status={status} map={CONTRACT_STATUS_TONE} label={CONTRACT_STATUS_LABELS[status]} />;
}

/** Workspace members for owner / approver pickers, plus the caller's id and role. */
export function useMembers(): { members: Member[]; me: string | null; role: string | null } {
  const [state, setState] = useState<{ members: Member[]; me: string | null; role: string | null }>({ members: [], me: null, role: null });
  useEffect(() => {
    api<{ members: Member[]; me: string; role: string }>("/api/contracts/members")
      .then((r) => setState({ members: r.members, me: r.me, role: r.role }))
      .catch(() => undefined);
  }, []);
  return state;
}

export function memberLabel(members: Member[], id: string | null | undefined, me?: string | null): string {
  if (!id) return "Unassigned";
  if (id === me) return "You";
  const m = members.find((x) => x.user_id === id);
  return m?.email ?? (m?.role === "owner" ? "Workspace owner" : `Member ${id.slice(0, 6)}`);
}

export function minorToInput(minor: number): string {
  return (minor / 100).toFixed(2);
}

export function inputToMinor(v: string): number {
  const n = Number(v.replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? Math.max(0, Math.round(n * 100)) : 0;
}
