/** What a run's status means on screen, and stopping or repeating one. No React, so it can be tested on its own. */
import type { Tone } from "@/components/ui/pill";

export const RUN_STATUS: Record<string, { label: string; tone: Tone }> = {
  queued: { label: "Waiting to start", tone: "neutral" },
  running: { label: "Running", tone: "info" },
  awaiting_approval: { label: "Waiting for approval", tone: "warning" },
  done: { label: "Done", tone: "success" },
  failed: { label: "Failed", tone: "danger" },
  cancelled: { label: "Stopped", tone: "neutral" },
};

/** Still going, so its status will change without anybody pressing anything. */
export const isActiveRun = (status: string | null | undefined): boolean => status === "queued" || status === "running" || status === "awaiting_approval";

export function runButtons(status: string | null | undefined, canEdit: boolean): { stop: boolean; retry: boolean } {
  return { stop: canEdit && isActiveRun(status), retry: canEdit && (status === "failed" || status === "cancelled") };
}

export interface RunNotice {
  tone: "success" | "error" | "info";
  text: string;
}

async function errorText(res: Response, fallback: string): Promise<string> {
  const d = (await res.json().catch(() => null)) as { error?: unknown; detail?: unknown } | null;
  if (typeof d?.detail === "string") return d.detail;
  return res.status !== 404 && typeof d?.error === "string" ? d.error : fallback;
}

/** Stop a run. One that finished in the meantime is not an error worth alarming anybody about. */
export async function stopRun(id: string, wasRunning: boolean): Promise<RunNotice> {
  const res = await fetch(`/api/agents/runs/${id}`, { method: "DELETE" }).catch(() => null);
  if (!res) return { tone: "error", text: "Could not stop the run. Check your connection and try again." };
  if (res.status === 404) return { tone: "info", text: "This run had already finished." };
  if (!res.ok) return { tone: "error", text: await errorText(res, "Could not stop the run.") };
  return { tone: "success", text: wasRunning ? "Stopping. If the agent is in the middle of a step, it stops as soon as that step ends." : "Stopped. Nothing more will happen in this run." };
}

/** Queue the same request again as a new run. */
export async function retryRun(id: string): Promise<RunNotice> {
  const res = await fetch(`/api/agents/runs/${id}/retry`, { method: "POST" }).catch(() => null);
  if (!res) return { tone: "error", text: "Could not start it again. Check your connection and try again." };
  if (!res.ok) return { tone: "error", text: await errorText(res, "Could not start it again. The agent may have been deleted.") };
  return { tone: "success", text: "Started again as a new run. It appears at the top of the list." };
}
