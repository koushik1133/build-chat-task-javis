"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { useConfirm } from "@/components/ui/confirm-dialog";
import type { Notice } from "@/app/(app)/settings/security/page";
import type { MemberSecurity } from "@/lib/security/reset";
import { securityFetch } from "./api";
import { Card } from "./card";

interface Data { members: MemberSecurity[]; reset_available: boolean; reset_problem: string | null; can_transfer: boolean }

/** Who has two step on, resets members asked for, and handing over a client workspace. Owners and admins only. */
export function MembersCard({ notify }: { notify: (n: Notice) => void }) {
  const confirm = useConfirm();
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await securityFetch<Data>("/api/team/two-step"));
    } catch {
      setData(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return null;

  async function act(m: MemberSecurity, ask: { title: string; body: string; confirmLabel: string }, url: string, body: unknown, done: string) {
    if (!(await confirm({ ...ask, tone: "danger" }))) return;
    setBusy(m.membership_id);
    try {
      await securityFetch(url, "POST", body);
      notify({ tone: "success", text: done });
      await load();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "That did not work. Try again." });
    } finally {
      setBusy(null);
    }
  }

  const waiting = data.members.some((m) => m.reset_requested_at);
  return (
    <Card title="Members" text="A member who lost their authenticator asks for a reset from the sign in screen. Only then can it be removed here.">
      {waiting && !data.reset_available && <Banner tone="error">{data.reset_problem}</Banner>}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {data.members.map((m) => (
          <li key={m.membership_id} className="flex flex-wrap items-center gap-3 p-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">
                <bdi>{m.email ?? "Workspace owner"}</bdi>
              </p>
              <p className="text-xs text-muted-foreground">{m.role}</p>
            </div>
            <Pill tone={m.two_step ? "success" : "neutral"}>{m.two_step ? "Two step on" : "Two step off"}</Pill>
            {m.reset_requested_at && (
              <Button type="button" variant="outline" size="sm" touch disabled={busy !== null || !data.reset_available} onClick={() => void act(m, { title: "Reset two step sign in?", body: `${m.email ?? "This member"} asked for this. Their authenticator is removed, all their devices are signed out and they get an email. Check it really is them first.`, confirmLabel: "Reset" }, `/api/team/${encodeURIComponent(m.membership_id)}/reset-two-step`, {}, "Two step sign in was reset.")}>
                Reset two step
              </Button>
            )}
            {data.can_transfer && m.role !== "owner" && (
              <Button type="button" variant="ghost" size="sm" touch disabled={busy !== null} onClick={() => void act(m, { title: "Transfer ownership?", body: `${m.email ?? "This member"} becomes the owner of this workspace and you become an admin.`, confirmLabel: "Transfer" }, "/api/team/transfer-ownership", { membership_id: m.membership_id }, "Ownership was transferred.")}>
                Make owner
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
