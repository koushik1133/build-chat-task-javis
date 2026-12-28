/**
 * Staff moving a booking: what the screen sends and how it reads the reply. No server imports, so the booking panel
 * and the server share these shapes.
 */

export interface MoveWarning {
  code: "blocked_time" | "on_leave" | "off_hours" | "job_clash";
  message: string;
}

/** What happened to the field job made from the booking when staff asked for it to move too. */
export interface JobMove {
  id: string;
  number: string;
  moved: boolean;
  error?: string;
}

export interface MoveBody {
  startsAt: string;
  moveJob: boolean;
}

/**
 * Send a move. When the server answers that the time is blocked, or somebody is off then, ask; only a yes sends it
 * again with `force`. Resolves null when the person keeps the old time.
 */
export async function requestMove(
  send: (body: Record<string, unknown>) => Promise<Response>,
  body: MoveBody,
  confirmAnyway: (warnings: MoveWarning[]) => Promise<boolean>
): Promise<{ job: JobMove | null } | null> {
  let force = false;
  for (;;) {
    const res = await send({ action: "reschedule", ...body, ...(force ? { force: true } : {}) });
    const data = (await res.json().catch(() => null)) as { error?: string; detail?: unknown; warnings?: MoveWarning[]; job?: JobMove | null } | null;
    if (res.ok) return { job: data?.job ?? null };
    if (!force && data?.error === "confirm_move" && data.warnings?.length) {
      if (!(await confirmAnyway(data.warnings))) return null;
      force = true;
      continue;
    }
    throw new Error((typeof data?.detail === "string" ? data.detail : null) ?? data?.error ?? `Request failed (${res.status})`);
  }
}

/** A job that has a time still to come can move with its booking. */
export function canMoveJob(job: { status: string } | null | undefined): boolean {
  return job?.status === "scheduled";
}

/** The line shown after a move: who was told, and where the field job ended up. */
export function moveNotice(input: { hasEmail: boolean; job: { number: string; status: string } | null; jobMove: JobMove | null }): { tone: "success" | "warn"; text: string } {
  const told = input.hasEmail ? "Moved. The customer was emailed the new time." : "Moved. This customer has no email, so nobody was told: let them know.";
  const { job, jobMove } = input;
  if (jobMove?.moved) return { tone: "success", text: `${told} Job ${jobMove.number} moved with it.` };
  if (jobMove) return { tone: "warn", text: `${told} Job ${jobMove.number} could not be moved${jobMove.error ? ` (${jobMove.error.replace(/\.$/, "")})` : ""}: change its time in Dispatch.` };
  // A job with a time of its own keeps it, and sends its reminders for that time.
  if (job && ["scheduled", "en_route", "on_site"].includes(job.status)) return { tone: "warn", text: `${told} Job ${job.number} was not moved: change its time in Dispatch too.` };
  return { tone: "success", text: told };
}
