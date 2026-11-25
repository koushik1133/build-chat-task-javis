import { appOrigin } from "@/lib/share-tokens";
import type { ApplicationDTO } from "./types";

/** API v1 views: never expose CV text, answers, cover letters, AI drafts or rejection notes. */
export function toPublicApplication(a: ApplicationDTO) {
  return {
    id: a.id,
    posting_id: a.posting_id,
    posting_title: a.posting_title,
    candidate_id: a.candidate_id,
    candidate_name: a.candidate_name,
    candidate_email: a.candidate_email,
    stage: a.stage,
    status: a.status,
    rejection_reason: a.rejection_reason,
    source: a.source,
    stage_changed_at: a.stage_changed_at,
    created_at: a.created_at,
    updated_at: a.updated_at,
  };
}

export function careersPath(orgSlug: string, jobSlug?: string): string {
  return `/careers/${encodeURIComponent(orgSlug)}${jobSlug ? `/${encodeURIComponent(jobSlug)}` : ""}`;
}

export function publicJobUrls(orgSlug: string, jobSlug: string): { url: string; apply_url: string } {
  const origin = appOrigin().replace(/\/$/, "");
  return { url: `${origin}${careersPath(orgSlug, jobSlug)}`, apply_url: `${origin}/api/careers/${encodeURIComponent(orgSlug)}/${encodeURIComponent(jobSlug)}/apply` };
}
