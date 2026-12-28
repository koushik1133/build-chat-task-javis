import { unassignedJobsTomorrow, getJob } from "@/lib/scheduling/jobs";
import type { PlaybookDef } from "./types";

/**
 * A field-service job scheduled for tomorrow (org timezone) with nobody assigned.
 * Entity id = the job id. Only fires for workspaces that use field service.
 */
export const unassignedJobTomorrow: PlaybookDef = {
  id: "unassigned-job-tomorrow",
  name: "Unassigned job tomorrow",
  description: "Spots jobs booked for tomorrow that have no technician, finds who is free and proposes an assignment.",
  eventTypes: ["job.created", "job.scheduled", "shift.published", "leave.decided"],
  cooldownHours: 12,
  defaultTools: ["jobs.status", "scheduling.find_slot", "workforce.schedule_gaps", "jobs.assign"],
  async detect(userId) {
    const jobs = await unassignedJobsTomorrow(userId).catch(() => []);
    return jobs.slice(0, 5).map((j) => j.id);
  },
  async buildPrompt(userId, jobId) {
    const job = await getJob(userId, jobId).catch(() => null);
    const what = job ? `${job.number} "${job.title}" at ${job.scheduled_start ?? "an unknown time"}${job.address_text ? ` (${job.address_text})` : ""}` : `Job ${jobId}`;
    return [
      `${what} is scheduled for tomorrow but nobody is assigned.`,
      "",
      "1. Call jobs.status with this job_id to read the details.",
      "2. Call workforce.schedule_gaps for tomorrow to see who is rostered, on leave or already busy.",
      "3. Propose one technician with jobs.assign at the job's scheduled time (this pauses for approval). If it reports conflicts, try the next best person.",
      "4. If nobody can take it, add a jobs.status note explaining why and finish.",
    ].join("\n");
  },
};
