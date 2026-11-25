import { query, queryOne } from "@/lib/dsql";
import { removeObject } from "@/lib/attachments/storage";
import { tableExists } from "@/lib/table-exists";
import { parseJsonArray, parseJsonObject } from "./postings";

/**
 * Candidates as data subjects: identity for DSR intake, the access/export
 * bundle, erasure (anonymise or delete) and the "not hired after N days"
 * retention sweep. Hired candidates keep their staff profile — that is an
 * employment record, not recruiting data.
 */

export const ERASED_CANDIDATE_NAME = "Erased candidate";

export async function resolveCandidateIdentity(dataId: string, candidateId: string): Promise<{ name: string | null; email: string | null; phone: string | null } | null> {
  const c = await queryOne<{ full_name: string; email: string; phone: string | null; erased_at: string | null }>(
    `SELECT full_name, email, phone, erased_at FROM candidates WHERE user_id = $1 AND id = $2`,
    [dataId, candidateId]
  ).catch(() => null);
  if (!c) return null;
  return { name: c.full_name, email: c.erased_at || c.email.startsWith("erased:") ? null : c.email, phone: c.phone };
}

export interface CandidateExport {
  profile: Record<string, unknown> | null;
  applications: Array<Record<string, unknown>>;
  interviews: Array<Record<string, unknown>>;
  scorecards: Array<Record<string, unknown>>;
  offers: Array<Record<string, unknown>>;
  files: Array<Record<string, unknown>>;
}

const isoAll = (rows: Array<Record<string, unknown>>) =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v])));

/** Column-whitelisted export (never staff ids, never the raw CV bytes). */
export async function exportCandidate(dataId: string, candidateId: string): Promise<CandidateExport> {
  const empty: CandidateExport = { profile: null, applications: [], interviews: [], scorecards: [], offers: [], files: [] };
  if (!(await tableExists("candidates"))) return empty;
  const profile = await queryOne<Record<string, unknown>>(
    `SELECT id, full_name, email, phone, location, links, source, consent_at, hired_at, created_at, last_activity_at FROM candidates WHERE user_id = $1 AND id = $2`,
    [dataId, candidateId]
  );
  if (!profile) return empty;
  const apps = await query<Record<string, unknown> & { id: string; answers: string }>(
    `SELECT a.id, p.title AS job_title, a.stage, a.status, a.answers, a.cover_letter, a.submitted_details, a.cv_text, a.source, a.created_at, a.stage_changed_at
       FROM job_applications a LEFT JOIN job_postings p ON p.id = a.posting_id AND p.user_id = a.user_id
      WHERE a.user_id = $1 AND a.candidate_id = $2 ORDER BY a.created_at DESC LIMIT 200`,
    [dataId, candidateId]
  );
  const ids = apps.map((a) => a.id);
  const [interviews, scorecards, offers, files] = ids.length
    ? await Promise.all([
        query<Record<string, unknown>>(`SELECT application_id, title, mode, scheduled_at, duration_minutes, status, created_at FROM interviews WHERE user_id = $1 AND application_id = ANY($2) LIMIT 500`, [dataId, ids]),
        query<Record<string, unknown> & { ratings: string }>(`SELECT application_id, ratings, recommendation, notes, submitted_at FROM scorecards WHERE user_id = $1 AND application_id = ANY($2) AND status = 'submitted' LIMIT 500`, [dataId, ids]),
        query<Record<string, unknown>>(`SELECT application_id, title, status, start_date::text AS start_date, salary_minor, currency, salary_period, sent_at, accepted_at, declined_at FROM job_offers WHERE user_id = $1 AND application_id = ANY($2) LIMIT 100`, [dataId, ids]),
        query<Record<string, unknown>>(`SELECT id, file_name, content_type, size_bytes, sha256, created_at FROM attachments WHERE user_id = $1 AND entity_kind = 'candidate' AND entity_id = $2 AND deleted_at IS NULL LIMIT 100`, [dataId, candidateId]).catch(() => []),
      ])
    : [[], [], [], await query<Record<string, unknown>>(`SELECT id, file_name, content_type, size_bytes, sha256, created_at FROM attachments WHERE user_id = $1 AND entity_kind = 'candidate' AND entity_id = $2 AND deleted_at IS NULL LIMIT 100`, [dataId, candidateId]).catch(() => [])];
  return {
    profile: isoAll([{ ...profile, links: parseJsonArray<string>(String(profile.links ?? "[]")) }])[0],
    applications: isoAll(apps.map((a) => ({ ...a, answers: parseJsonObject(a.answers) }))),
    interviews: isoAll(interviews),
    scorecards: isoAll(scorecards.map((s) => ({ ...s, ratings: parseJsonArray<Record<string, unknown>>(s.ratings) }))),
    offers: isoAll(offers),
    files: isoAll(files),
  };
}

async function count(sql: string, params: unknown[]): Promise<number> {
  const rows = await query<{ id: string }>(`${sql} RETURNING id`, params);
  return rows.length;
}

/**
 * Erase one candidate. "delete" removes the candidate, applications and every
 * child row; "anonymize" keeps the pipeline skeleton (stage/status/dates, for
 * hiring metrics) but drops identity, CV, answers, notes and free text. CV
 * bytes are deleted from storage in both modes.
 */
export async function eraseCandidate(dataId: string, candidateId: string, mode: "anonymize" | "delete"): Promise<Record<string, number>> {
  const affected: Record<string, number> = {};
  if (!(await tableExists("candidates"))) return affected;
  const files = await query<{ id: string; storage_path: string }>(
    `SELECT id, storage_path FROM attachments WHERE user_id = $1 AND entity_kind = 'candidate' AND entity_id = $2`,
    [dataId, candidateId]
  ).catch(() => []);
  for (const f of files) await removeObject(f.storage_path).catch(() => undefined);
  affected.candidate_files = files.length ? await count(`DELETE FROM attachments WHERE user_id = $1 AND id = ANY($2)`, [dataId, files.map((f) => f.id)]) : 0;

  const appIds = (await query<{ id: string }>(`SELECT id FROM job_applications WHERE user_id = $1 AND candidate_id = $2 LIMIT 500`, [dataId, candidateId])).map((a) => a.id);
  if (appIds.length) {
    // Offer letters that never became an employment record lose the candidate's signer identity.
    const docIds = (
      await query<{ document_id: string }>(`SELECT document_id FROM job_offers WHERE user_id = $1 AND application_id = ANY($2) AND document_id IS NOT NULL AND status <> 'accepted'`, [dataId, appIds])
    ).map((d) => d.document_id);
    if (docIds.length && (await tableExists("document_signers"))) {
      affected.offer_signers = await count(
        `UPDATE document_signers SET name = $3, email = '', ip = NULL, user_agent = NULL, signature_text = NULL WHERE user_id = $1 AND document_id = ANY($2) AND role = 'Candidate'`,
        [dataId, docIds, ERASED_CANDIDATE_NAME]
      );
    }
    if (mode === "delete") {
      affected.application_events = await count(`DELETE FROM application_events WHERE user_id = $1 AND application_id = ANY($2)`, [dataId, appIds]);
      affected.scorecards = await count(`DELETE FROM scorecards WHERE user_id = $1 AND application_id = ANY($2)`, [dataId, appIds]);
      affected.interviews = await count(`DELETE FROM interviews WHERE user_id = $1 AND application_id = ANY($2)`, [dataId, appIds]);
      affected.job_offers = await count(`DELETE FROM job_offers WHERE user_id = $1 AND application_id = ANY($2) AND status <> 'accepted'`, [dataId, appIds]);
      affected.job_applications = await count(`DELETE FROM job_applications WHERE user_id = $1 AND id = ANY($2)`, [dataId, appIds]);
    } else {
      affected.application_events = await count(`DELETE FROM application_events WHERE user_id = $1 AND application_id = ANY($2) AND kind IN ('note', 'email', 'ai')`, [dataId, appIds]);
      affected.scorecards = await count(`UPDATE scorecards SET notes = NULL, ratings = '[]', updated_at = NOW() WHERE user_id = $1 AND application_id = ANY($2)`, [dataId, appIds]);
      affected.interviews = await count(`UPDATE interviews SET location = NULL, proposed_slots = '[]', updated_at = NOW() WHERE user_id = $1 AND application_id = ANY($2)`, [dataId, appIds]);
      affected.job_applications = await count(
        `UPDATE job_applications SET answers = '{}', cover_letter = NULL, submitted_details = NULL, cv_text = NULL, cv_attachment_id = NULL, ai_summary = NULL, ai_summary_at = NULL, rejection_note = NULL, updated_at = NOW() WHERE user_id = $1 AND id = ANY($2)`,
        [dataId, appIds]
      );
    }
  }
  affected.candidates =
    mode === "delete"
      ? await count(`DELETE FROM candidates WHERE user_id = $1 AND id = $2`, [dataId, candidateId])
      : await count(
          `UPDATE candidates SET full_name = $3, email = 'erased:' || id, phone = NULL, location = NULL, links = '[]', tags = '[]', erased_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2`,
          [dataId, candidateId, ERASED_CANDIDATE_NAME]
        );
  return affected;
}

/**
 * Retention hook (privacy `candidates_unhired` kind): erase candidates that
 * were never hired and whose last activity is older than the cutoff. Bounded
 * per run; each candidate is erased by its own small statements.
 */
export async function applyCandidateRetention(dataId: string, cutoffIso: string, del: boolean, limit: number): Promise<number> {
  if (!(await tableExists("candidates"))) return 0;
  const due = await query<{ id: string }>(
    `SELECT c.id FROM candidates c
      WHERE c.user_id = $1 AND c.hired_at IS NULL AND c.erased_at IS NULL AND c.last_activity_at < $2
        AND NOT EXISTS (SELECT 1 FROM job_applications a WHERE a.user_id = c.user_id AND a.candidate_id = c.id AND (a.status = 'hired' OR a.updated_at >= $2))
      ORDER BY c.last_activity_at ASC LIMIT $3`,
    [dataId, cutoffIso, Math.min(Math.max(limit, 1), 100)]
  ).catch(() => []);
  let n = 0;
  for (const c of due) {
    try {
      await eraseCandidate(dataId, c.id, del ? "delete" : "anonymize");
      n++;
    } catch (err) {
      console.error("[retention] candidate erase failed:", err instanceof Error ? err.message : err);
    }
  }
  return n;
}
