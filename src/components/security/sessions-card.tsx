"use client";

import { useCallback, useEffect, useState } from "react";
import { Laptop, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { useFormat } from "@/components/i18n/provider";
import type { Notice } from "@/app/(app)/settings/security/page";
import type { SessionView } from "@/lib/security/devices";
import { securityFetch } from "./api";
import { Card } from "./card";

export function SessionsCard({ notify }: { notify: (n: Notice) => void }) {
  const fmt = useFormat();
  const confirm = useConfirm();
  const [rows, setRows] = useState<SessionView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await securityFetch<{ sessions: SessionView[] }>("/api/account/sessions")).sessions);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load your devices.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key);
    try {
      notify({ tone: "success", text: await fn() });
      await load();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "That did not work. Try again." });
    } finally {
      setBusy(null);
    }
  }

  async function everywhere() {
    if (!(await confirm({ title: "Sign out on all other devices?", body: "You stay signed in here.", confirmLabel: "Sign out", tone: "danger" }))) return;
    await act("all", async () => {
      const r = await securityFetch<{ complete: boolean }>("/api/account/sessions/sign-out-everywhere", "POST", {});
      return r.complete ? "Your other devices were signed out." : "Your other devices were signed out here. The sign in service could not be reached, so press it again in a minute to be sure.";
    });
  }

  return (
    <Card
      title="Where you are signed in"
      text="Devices this app has seen. One you have not used since this list began may be missing, but signing out everywhere covers it."
      action={
        <Button type="button" variant="outline" touch disabled={busy !== null} onClick={() => void everywhere()}>
          <LogOut className="h-4 w-4 rtl:-scale-x-100" aria-hidden /> Sign out everywhere else
        </Button>
      }
    >
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !rows ? (
        <Loading label="Loading devices…" />
      ) : rows.length === 0 ? (
        <Empty icon={<Laptop className="h-5 w-5" aria-hidden />} title="No devices yet" text="Devices appear here the next time they are used." />
      ) : (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 p-3">
              <Laptop className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                  {r.label} {r.current && <Pill tone="success">This device</Pill>}
                </p>
                <p className="text-xs text-muted-foreground">
                  Last used {fmt.date(r.last_seen_at)}
                  {r.network && <> · network <span dir="ltr">{r.network}</span></>}
                </p>
              </div>
              {!r.current && (
                <Button type="button" variant="outline" size="sm" touch disabled={busy !== null} aria-label={`Sign out ${r.label}`} onClick={() => void act(r.id, async () => { await securityFetch(`/api/account/sessions/${r.id}`, "DELETE"); return "That device was signed out."; })}>
                  Sign out
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
