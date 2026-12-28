"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, PencilLine, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { fmtDateTime, jsonFetch } from "@/components/workforce/shared";
import type { FixDTO } from "@/lib/timeclock/fixes";
import type { Notify } from "./time-clock-page";

export function FixesTab({ timezone, canDecide, notify }: { timezone: string; canDecide: boolean; notify: Notify }) {
  const [status, setStatus] = useState("pending");
  const [fixes, setFixes] = useState<FixDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setFixes((await jsonFetch<{ fixes: FixDTO[] }>(`/api/time-clock/fixes?status=${status}`, { fallback: "Could not load requests" })).fixes);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load requests");
    }
  }, [status]);
  useEffect(() => {
    void load();
  }, [load]);

  async function decide(f: FixDTO, decision: "approve" | "reject") {
    if (decision === "reject" && !(await confirmDialog({ title: "Reject this request?", body: `${f.staff_name ?? "The team member"}'s hours stay as they are.`, confirmLabel: "Reject", tone: "danger" }))) return;
    setBusy(f.id);
    try {
      await jsonFetch(`/api/time-clock/fixes/${f.id}`, { method: "POST", body: JSON.stringify({ decision }), fallback: "Could not save the decision" });
      notify("success", decision === "approve" ? "Approved. The hours are updated." : "Rejected.");
      await load();
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Could not save the decision");
    } finally {
      setBusy(null);
    }
  }

  const span = (a: string | null, b: string | null) => `${a ? fmtDateTime(a, timezone) : "not recorded"} – ${b ? fmtDateTime(b, timezone) : "open"}`;

  return (
    <div className="space-y-3">
      <Field label="Show" className="max-w-xs">
        <Select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="pending">Waiting</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
        </Select>
      </Field>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !fixes ? (
        <SkeletonList count={3} itemClassName="h-20" label="Loading requests…" />
      ) : fixes.length === 0 ? (
        <Empty icon={<PencilLine className="h-6 w-6" aria-hidden />} title="No requests here" text="When someone forgets to clock in or out they can send the right times, and you decide here." />
      ) : (
        <ul className="space-y-2">
          {fixes.map((f) => (
            <li key={f.id} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 text-sm">
                <p className="font-medium">{f.staff_name ?? f.staff_id} {status !== "pending" && <Pill tone={f.status === "approved" ? "success" : "danger"}>{f.status}</Pill>}</p>
                {f.status === "pending" && f.current && <p className="text-muted-foreground">Now: {span(f.current.clock_in, f.current.clock_out)}</p>}
                <p>Asked: {span(f.clock_in ?? f.current?.clock_in ?? null, f.clock_out ?? f.current?.clock_out ?? null)}{f.break_minutes !== null ? `, ${f.break_minutes} min unpaid break` : ""}</p>
                <p dir="auto" className="break-words text-muted-foreground">{f.reason}</p>
              </div>
              {f.status === "pending" && canDecide && (
                <div className="flex shrink-0 gap-2">
                  <Button touch disabled={busy !== null} onClick={() => void decide(f, "approve")}><Check className="h-4 w-4" aria-hidden /> Approve</Button>
                  <Button touch variant="outline" disabled={busy !== null} onClick={() => void decide(f, "reject")}><X className="h-4 w-4" aria-hidden /> Reject</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
