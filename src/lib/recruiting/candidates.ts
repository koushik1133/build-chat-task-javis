import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { likeContains } from "@/lib/like";
import { RecruitingError } from "./errors";
import { parseJsonArray } from "./postings";
import type { CandidateDTO } from "./types";

/** Candidates: one row per (org, email) — every application by the same address reuses it. */

interface CandidateRow {
  id: string;
  full_name: string;
  email: string;
  phone: string | null;
  location: string | null;
  links: string;
  source: string;
  tags: string;
  consent_at: string | Date | null;
  hired_at: string | Date | null;
  erased_at: string | Date | null;
  created_at: string | Date;
  last_activity_at: string | Date;
}

const COLS = `id, full_name, email, phone, location, links, source, tags, consent_at, hired_at, erased_at, created_at, last_activity_at`;
const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

export function toCandidateDTO(r: CandidateRow): CandidateDTO {
  return {
    id: r.id,
    full_name: r.full_name,
    email: r.email,
    phone: r.phone,
    location: r.location,
    links: parseJsonArray<string>(r.links).filter((x): x is string => typeof x === "string"),
    source: r.source,
    tags: parseJsonArray<string>(r.tags).filter((x): x is string => typeof x === "string"),
    consent_at: iso(r.consent_at),
    hired_at: iso(r.hired_at),
    created_at: iso(r.created_at) as string,
    last_activity_at: iso(r.last_activity_at) as string,
  };
}

export const CANDIDATE_SOURCES = ["careers", "manual", "referral", "import", "api", "agency"] as const;

export const CandidateInputSchema = z
  .object({
    full_name: z.string().trim().min(1).max(160),
    email: z.string().trim().email().max(320),
    phone: z.string().trim().max(40).nullable().optional(),
    location: z.string().trim().max(120).nullable().optional(),
    links: z.array(z.string().trim().url().max(500)).max(5).default([]),
    source: z.enum(CANDIDATE_SOURCES).default("manual"),
  })
  .strict();
export type CandidateInput = z.infer<typeof CandidateInputSchema>;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase().slice(0, 320);
}

/** Only http(s) links survive (no javascript:/data: links rendered in the drawer). */
export function cleanLinks(links: readonly string[] | null | undefined): string[] {
  return (links ?? [])
    .map((l) => String(l).trim())
    .filter((l) => /^https?:\/\/[^\s]+$/i.test(l))
    .map((l) => l.slice(0, 500))
    .slice(0, 5);
}

export async function getCandidate(dataId: string, id: string): Promise<CandidateDTO | null> {
  const row = await queryOne<CandidateRow>(`SELECT ${COLS} FROM candidates WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return row ? toCandidateDTO(row) : null;
}

export async function findCandidateByEmail(dataId: string, email: string): Promise<CandidateDTO | null> {
  const row = await queryOne<CandidateRow>(`SELECT ${COLS} FROM candidates WHERE user_id = $1 AND email = $2`, [dataId, normalizeEmail(email)]);
  return row ? toCandidateDTO(row) : null;
}

/**
 * Dedupe by email per org: when staff add a candidate, an existing one gets the newest name/phone/
 * links (blank inputs never wipe stored values); a new address inserts. A concurrent insert for the
 * same address loses the unique index and re-reads.
 *
 * `keepExisting` is for unverified sources (the public careers form): anyone can type someone else's
 * address, so an existing candidate's details are returned untouched.
 */
export async function upsertCandidate(dataId: string, input: CandidateInput & { consent?: boolean }, opts: { keepExisting?: boolean } = {}): Promise<{ candidate: CandidateDTO; created: boolean }> {
  const email = normalizeEmail(input.email);
  const links = cleanLinks(input.links);
  const existing = await findCandidateByEmail(dataId, email);
  if (existing && opts.keepExisting) {
    await touchCandidate(dataId, existing.id);
    return { candidate: existing, created: false };
  }
  if (existing) {
    await query(
      `UPDATE candidates SET full_name = $3, phone = COALESCE($4, phone), location = COALESCE($5, location), links = CASE WHEN $6 = '[]' THEN links ELSE $6 END,
          consent_at = CASE WHEN $7 THEN NOW() ELSE consent_at END, erased_at = NULL, last_activity_at = NOW(), updated_at = NOW()
        WHERE user_id = $1 AND id = $2`,
      [dataId, existing.id, input.full_name, input.phone ?? null, input.location ?? null, JSON.stringify(links), Boolean(input.consent)]
    );
    return { candidate: (await getCandidate(dataId, existing.id)) ?? existing, created: false };
  }
  const id = randomUUID();
  try {
    await query(
      `INSERT INTO candidates (id, user_id, full_name, email, phone, location, links, source, tags, consent_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '[]', CASE WHEN $9 THEN NOW() ELSE NULL END)`,
      [id, dataId, input.full_name, email, input.phone ?? null, input.location ?? null, JSON.stringify(links), input.source, Boolean(input.consent)]
    );
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      const again = await findCandidateByEmail(dataId, email);
      if (again) return { candidate: again, created: false };
    }
    throw err;
  }
  const created = await getCandidate(dataId, id);
  if (!created) throw new RecruitingError(500, "candidate insert vanished");
  return { candidate: created, created: true };
}

export async function listCandidates(dataId: string, opts: { q?: string | null; limit?: number } = {}): Promise<CandidateDTO[]> {
  const params: unknown[] = [dataId];
  let where = "user_id = $1 AND erased_at IS NULL";
  if (opts.q?.trim()) {
    params.push(likeContains(opts.q.trim().toLowerCase().slice(0, 100)));
    where += ` AND (lower(full_name) LIKE $2 OR email LIKE $2)`;
  }
  params.push(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  const rows = await query<CandidateRow>(`SELECT ${COLS} FROM candidates WHERE ${where} ORDER BY last_activity_at DESC LIMIT $${params.length}`, params);
  return rows.map(toCandidateDTO);
}

export async function touchCandidate(dataId: string, id: string): Promise<void> {
  await query(`UPDATE candidates SET last_activity_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, id]).catch(() => undefined);
}
