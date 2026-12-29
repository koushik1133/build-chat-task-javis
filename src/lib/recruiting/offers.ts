import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { emitEvent } from "@/lib/events/bus";
import { createDocument, getDocument, voidDocument } from "@/lib/documents/documents";
import { sendForSignature } from "@/lib/documents/signing";
import { AlreadyMemberError, createInvite, sendInviteEmail } from "@/lib/team";
import { createStaff, StaffInputSchema } from "@/lib/workforce/staff";
import { createChecklist } from "@/lib/people/checklists";
import { staffIdForUser } from "@/lib/people/access";
import { minorDigitsFor, minorToMajor, storedMinor } from "@/lib/money/minor";
import { RecruitingError } from "./errors";
import { logTimeline, requireApplication } from "./applications";
import { orgName } from "./emails";
import { requirePosting } from "./postings";
import { OFFER_STATUSES, SALARY_PERIODS, staffEmploymentType, type ApplicationDTO, type OfferDTO, type OfferStatus, type PostingDTO, type SalaryPeriod } from "./types";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Offers ride on documents + multi-signer e-sign. A signed offer document is
 * "accepted", which runs the hire: staff profile, optional team invite and an
 * onboarding checklist. Acceptance is detected lazily (drawer refresh) and by
 * the cron sweep `reconcileOffers`, so the documents module stays untouched.
 */

interface OfferRow {
  id: string;
  application_id: string;
  document_id: string | null;
  document_status: string | null;
  status: string;
  title: string;
  start_date: string | null;
  salary_minor: string | number | null;
  currency: string | null;
  salary_period: string | null;
  amount_scale: number | null;
  invite_role: string | null;
  sent_at: string | Date | null;
  accepted_at: string | Date | null;
  declined_at: string | Date | null;
  hired_staff_id: string | null;
  created_at: string | Date;
}

const COLS = `o.id, o.application_id, o.document_id, d.status AS document_status, o.status, o.title, o.start_date::text AS start_date, o.salary_minor, o.currency, o.salary_period, o.amount_scale,
  o.invite_role, o.sent_at, o.accepted_at, o.declined_at, o.hired_staff_id, o.created_at`;
const FROM = `job_offers o LEFT JOIN documents d ON d.id = o.document_id AND d.user_id = o.user_id`;
const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());

function toDto(r: OfferRow): OfferDTO {
  return {
    id: r.id,
    application_id: r.application_id,
    document_id: r.document_id,
    document_status: r.document_status,
    status: (OFFER_STATUSES as readonly string[]).includes(r.status) ? (r.status as OfferStatus) : "draft",
    title: r.title,
    start_date: r.start_date ? r.start_date.slice(0, 10) : null,
    salary_minor: r.salary_minor === null ? null : storedMinor(Number(r.salary_minor), r.currency, r.amount_scale),
    currency: r.currency,
    salary_period: (SALARY_PERIODS as readonly string[]).includes(String(r.salary_period)) ? (r.salary_period as SalaryPeriod) : null,
    invite_role: r.invite_role,
    sent_at: iso(r.sent_at),
    accepted_at: iso(r.accepted_at),
    declined_at: iso(r.declined_at),
    hired_staff_id: r.hired_staff_id,
    created_at: iso(r.created_at) as string,
  };
}

export const INVITE_ROLES = ["member", "manager", "viewer"] as const;

export const OfferCreateSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    start_date: CalendarDate.nullable().optional(),
    salary_minor: z.number().int().min(0).max(1_000_000_000_00).nullable().optional(),
    currency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((s) => s.toUpperCase()).nullable().optional(),
    salary_period: z.enum(SALARY_PERIODS).nullable().optional(),
    template_id: z.string().trim().max(100).nullable().optional(),
    body_md: z.string().max(50_000).nullable().optional(),
    company_signer: z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().email().max(320) }).strict().nullable().optional(),
    invite_role: z.enum(INVITE_ROLES).nullable().optional(),
    expires_in_days: z.number().int().min(1).max(90).default(14),
  })
  .strict();
export type OfferCreate = z.infer<typeof OfferCreateSchema>;

export async function getOffer(dataId: string, id: string): Promise<OfferDTO | null> {
  const row = await queryOne<OfferRow>(`SELECT ${COLS} FROM ${FROM} WHERE o.user_id = $1 AND o.id = $2`, [dataId, id]);
  return row ? toDto(row) : null;
}

export async function listOffers(dataId: string, applicationId: string): Promise<OfferDTO[]> {
  const rows = await query<OfferRow>(`SELECT ${COLS} FROM ${FROM} WHERE o.user_id = $1 AND o.application_id = $2 ORDER BY o.created_at DESC LIMIT 20`, [dataId, applicationId]);
  return rows.map(toDto);
}

/** Plain-language default letter (used when no offer template is configured). Pure. */
export function defaultOfferBody(v: { candidate: string; job: string; org: string; start: string | null; salary: string | null; location: string | null }): string {
  return [
    `# Offer of employment`,
    ``,
    `Dear ${v.candidate},`,
    ``,
    `We are pleased to offer you the position of **${v.job}** at ${v.org}.`,
    ``,
    v.start ? `- **Start date:** ${v.start}` : `- **Start date:** to be agreed`,
    v.salary ? `- **Compensation:** ${v.salary}` : null,
    v.location ? `- **Location:** ${v.location}` : null,
    ``,
    `This offer is subject to the terms in your employment contract. Please sign below to accept.`,
    ``,
    `Sincerely,`,
    `${v.org}`,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

function money(minor: number | null | undefined, currency: string | null | undefined, period: string | null | undefined): string | null {
  if (minor == null || !currency) return null;
  return `${currency} ${minorToMajor(minor, currency).toLocaleString("en-US", { maximumFractionDigits: minorDigitsFor(currency) })}${period ? ` per ${period}` : ""}`;
}

export async function createOffer(dataId: string, applicationId: string, input: OfferCreate, actorId: string | null): Promise<OfferDTO> {
  const app = await requireApplication(dataId, applicationId);
  if (app.status !== "active") throw new RecruitingError(400, `The application is ${app.status}`);
  const open = await queryOne<{ id: string }>(`SELECT id FROM job_offers WHERE user_id = $1 AND application_id = $2 AND status IN ('draft', 'sent') LIMIT 1`, [dataId, applicationId]);
  if (open) throw new RecruitingError(409, "This candidate already has an open offer — void it first", { offer_id: open.id });
  const posting = await requirePosting(dataId, app.posting_id);
  const org = await orgName(dataId);
  const title = input.title ?? `Offer — ${posting.title}`;
  const salary = money(input.salary_minor, input.currency, input.salary_period);
  const templateId = input.template_id ?? posting.offer_template_id;
  const mergeData: Record<string, string> = {
    candidate_name: app.candidate_name,
    candidate_email: app.candidate_email,
    job_title: posting.title,
    department: posting.department ?? "",
    location: posting.location ?? "",
    start_date: input.start_date ?? "",
    salary: salary ?? "",
    company_name: org,
  };
  const signers = [{ name: app.candidate_name, email: app.candidate_email, role: "Candidate" }];
  if (input.company_signer) signers.unshift({ name: input.company_signer.name, email: input.company_signer.email, role: "Company" });
  const doc = await createDocument(
    dataId,
    {
      template_id: templateId ?? null,
      title,
      kind: "letter",
      body_md: templateId ? null : input.body_md ?? defaultOfferBody({ candidate: app.candidate_name, job: posting.title, org, start: input.start_date ?? null, salary, location: posting.location }),
      merge_data: mergeData,
      signing_order: "parallel",
      expires_in_days: input.expires_in_days,
      signers,
    },
    actorId
  );
  const id = randomUUID();
  await query(
    `INSERT INTO job_offers (id, user_id, application_id, document_id, status, title, start_date, salary_minor, currency, salary_period, invite_role, created_by, amount_scale)
     VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, $8, $9, $10, $11, $12)`,
    [id, dataId, applicationId, doc.id, title, input.start_date ?? null, input.salary_minor ?? null, input.currency ?? null, input.salary_period ?? null, input.invite_role ?? null, actorId, minorDigitsFor(input.currency ?? "USD")]
  );
  await advanceToOffer(dataId, app, posting);
  await logTimeline(dataId, applicationId, "offer", actorId, { offer_id: id, status: "draft", document_id: doc.id });
  return (await getOffer(dataId, id)) as OfferDTO;
}

/** Drafting an offer moves an earlier-stage application to the "offer" stage (when the pipeline has one). */
async function advanceToOffer(dataId: string, app: ApplicationDTO, posting: PostingDTO): Promise<void> {
  const keys = posting.stages.map((s) => s.key);
  const at = keys.indexOf(app.stage);
  const offerAt = keys.indexOf("offer");
  if (offerAt < 0 || at < 0 || at >= offerAt) return;
  const moved = await query<{ id: string }>(
    `UPDATE job_applications SET stage = 'offer', stage_changed_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND stage = $3 AND status = 'active' RETURNING id`,
    [dataId, app.id, app.stage]
  );
  if (moved.length) {
    await logTimeline(dataId, app.id, "stage", null, { from: app.stage, to: "offer", via: "offer" });
    void emitEvent(dataId, { type: "application.stage_changed", entity: "job_application", entityId: app.id, data: { posting_id: app.posting_id, candidate_id: app.candidate_id, from: app.stage, to: "offer", status: "active" } });
  }
}

export async function sendOffer(dataId: string, offerId: string, opts: { message?: string | null }, actorId: string | null): Promise<OfferDTO> {
  const offer = await getOffer(dataId, offerId);
  if (!offer) throw new RecruitingError(404, "Offer not found");
  if (!offer.document_id) throw new RecruitingError(400, "The offer has no document");
  if (offer.status !== "draft" && offer.status !== "sent") throw new RecruitingError(400, `The offer is ${offer.status}`);
  await sendForSignature(dataId, offer.document_id, { message: opts.message ?? null }, actorId);
  await query(`UPDATE job_offers SET status = 'sent', sent_at = COALESCE(sent_at, NOW()), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status IN ('draft', 'sent')`, [dataId, offerId]);
  await logTimeline(dataId, offer.application_id, "offer", actorId, { offer_id: offerId, status: "sent" });
  return (await getOffer(dataId, offerId)) as OfferDTO;
}

export async function voidOffer(dataId: string, offerId: string, actorId: string | null): Promise<OfferDTO> {
  const offer = await getOffer(dataId, offerId);
  if (!offer) throw new RecruitingError(404, "Offer not found");
  if (offer.status === "accepted") throw new RecruitingError(409, "An accepted offer cannot be voided");
  await query(`UPDATE job_offers SET status = 'void', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status IN ('draft', 'sent', 'declined')`, [dataId, offerId]);
  if (offer.document_id && (offer.document_status === "sent" || offer.document_status === "viewed" || offer.document_status === "draft")) {
    await voidDocument(dataId, offer.document_id, actorId).catch(() => undefined);
  }
  await logTimeline(dataId, offer.application_id, "offer", actorId, { offer_id: offerId, status: "void" });
  return (await getOffer(dataId, offerId)) as OfferDTO;
}

/**
 * Pull the e-sign outcome into the offer. Signed → accepted → hire (exactly
 * once: the sent→accepted flip is a conditional UPDATE). Declined/expired/void
 * documents close the offer.
 */
export async function syncOffer(dataId: string, offerId: string, ctx: { actorId?: string | null; orgId?: string | null } = {}): Promise<OfferDTO | null> {
  const offer = await getOffer(dataId, offerId);
  if (!offer || !offer.document_id || offer.status !== "sent") return offer;
  const doc = await getDocument(dataId, offer.document_id);
  if (!doc) return offer;
  if (doc.status === "signed") {
    const flipped = await query<{ id: string }>(`UPDATE job_offers SET status = 'accepted', accepted_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'sent' RETURNING id`, [dataId, offerId]);
    if (flipped.length) {
      await logTimeline(dataId, offer.application_id, "offer", null, { offer_id: offerId, status: "accepted" });
      await hireApplication(dataId, offer.application_id, { start_date: offer.start_date, invite_role: offer.invite_role as HireInput["invite_role"], offer_id: offerId, create_checklist: true }, { actorId: ctx.actorId ?? null, orgId: ctx.orgId ?? null }).catch(async (err) => {
        // Leave the offer accepted but surface why the hire did not complete.
        console.error("[recruiting] auto-hire failed", err);
        await logTimeline(dataId, offer.application_id, "hired", null, { error: err instanceof Error ? err.message : "hire failed" });
      });
    }
  } else if (doc.status === "declined") {
    await query(`UPDATE job_offers SET status = 'declined', declined_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'sent'`, [dataId, offerId]);
    await logTimeline(dataId, offer.application_id, "offer", null, { offer_id: offerId, status: "declined" });
  } else if (doc.status === "expired" || doc.status === "void") {
    await query(`UPDATE job_offers SET status = 'void', updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'sent'`, [dataId, offerId]);
  }
  return getOffer(dataId, offerId);
}

/** Cron hook: reconcile every sent offer whose document has reached a final state. */
export async function reconcileOffers(limit = 200): Promise<{ checked: number; accepted: number }> {
  const rows = await query<{ id: string; user_id: string }>(
    `SELECT o.id, o.user_id FROM job_offers o JOIN documents d ON d.id = o.document_id AND d.user_id = o.user_id
      WHERE o.status = 'sent' AND d.status IN ('signed', 'declined', 'expired', 'void') ORDER BY o.updated_at ASC LIMIT $1`,
    [Math.min(Math.max(limit, 1), 1000)]
  ).catch(() => []);
  let accepted = 0;
  for (const r of rows) {
    const o = await syncOffer(r.user_id, r.id).catch(() => null);
    if (o?.status === "accepted") accepted++;
  }
  // Accepted but not hired (the request died in between, or a fixable error): try again for a day. The hire itself happens once.
  const stuck = await query<{ id: string; user_id: string; application_id: string; start_date: string | null; invite_role: string | null }>(
    `SELECT o.id, o.user_id, o.application_id, o.start_date::text AS start_date, o.invite_role FROM job_offers o JOIN job_applications a ON a.id = o.application_id AND a.user_id = o.user_id
      WHERE o.status = 'accepted' AND o.hired_staff_id IS NULL AND a.status = 'active' AND o.accepted_at < NOW() - INTERVAL '5 minutes' AND o.accepted_at > NOW() - INTERVAL '1 day' ORDER BY o.accepted_at ASC LIMIT 20`
  ).catch(() => []);
  for (const s of stuck) {
    await hireApplication(s.user_id, s.application_id, { start_date: s.start_date, invite_role: s.invite_role as HireInput["invite_role"], offer_id: s.id, create_checklist: true }, { actorId: null }).catch((err) => console.error("[recruiting] hire retry failed", err));
  }
  return { checked: rows.length, accepted };
}

/* ---------- hire ---------- */

export const HireSchema = z
  .object({
    start_date: CalendarDate.nullable().optional(),
    role_title: z.string().trim().max(80).nullable().optional(),
    manager_staff_id: z.string().trim().max(100).nullable().optional(),
    invite_role: z.enum(INVITE_ROLES).nullable().optional(),
    onboarding_template_id: z.string().trim().max(100).nullable().optional(),
    create_checklist: z.boolean().default(true),
  })
  .strict();
export type HireInput = z.infer<typeof HireSchema> & { offer_id?: string | null };

export interface HireResult {
  application_id: string;
  staff_id: string;
  checklist_id: string | null;
  invite: { membership_id: string; email: string; role: string } | null;
}

/**
 * Hire: flip the application to hired exactly once, then create the staff
 * profile (department + manager from the posting), optional team invite and
 * onboarding checklist. If the profile cannot be created the flip is undone.
 */
export async function hireApplication(dataId: string, applicationId: string, input: HireInput, ctx: { actorId: string | null; orgId?: string | null }): Promise<HireResult> {
  const app = await requireApplication(dataId, applicationId);
  if (app.status === "hired") throw new RecruitingError(409, "This candidate is already hired");
  if (app.status === "withdrawn") throw new RecruitingError(400, "The candidate withdrew this application");
  const posting = await requirePosting(dataId, app.posting_id);
  const flipped = await withRetry(() =>
    query<{ id: string }>(
      `UPDATE job_applications SET status = 'hired', stage = 'hired', stage_changed_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = $3 AND stage = $4 RETURNING id`,
      [dataId, applicationId, app.status, app.stage]
    )
  );
  if (!flipped.length) throw new RecruitingError(409, "The application changed while hiring — reload and try again");

  let staffId: string;
  try {
    const existing = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND lower(email) = $2 ORDER BY active DESC, created_at DESC LIMIT 1`, [dataId, app.candidate_email.toLowerCase()]);
    if (existing) {
      staffId = existing.id;
      await query(`UPDATE staff_profiles SET active = TRUE, end_date = NULL, role_title = COALESCE($3, role_title), start_date = COALESCE($4, start_date), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [
        dataId,
        staffId,
        input.role_title ?? posting.title.slice(0, 80),
        input.start_date ?? null,
      ]);
    } else {
      const staff = await createStaff(
        dataId,
        StaffInputSchema.parse({
          display_name: app.candidate_name.slice(0, 120),
          email: app.candidate_email,
          role_title: (input.role_title ?? posting.title).slice(0, 80),
          employment_type: staffEmploymentType(posting.employment_type),
          location: posting.location?.slice(0, 120) ?? null,
          start_date: input.start_date ?? null,
        })
      );
      staffId = staff.id;
    }
    let managerStaffId = input.manager_staff_id ?? null;
    if (!managerStaffId && posting.hiring_manager_id) {
      managerStaffId = await staffIdForUser(dataId, posting.hiring_manager_id);
    }
    if (managerStaffId) {
      const ok = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, managerStaffId]);
      if (!ok) throw new RecruitingError(404, "Manager staff profile not found");
    }
    await query(`UPDATE staff_profiles SET department = COALESCE($3, department), manager_id = COALESCE($4, manager_id), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, staffId, posting.department, managerStaffId === staffId ? null : managerStaffId]);
  } catch (err) {
    await query(`UPDATE job_applications SET status = $3, stage = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND status = 'hired'`, [dataId, applicationId, app.status, app.stage]).catch(() => undefined);
    throw err;
  }

  await query(`UPDATE candidates SET hired_at = COALESCE(hired_at, NOW()), last_activity_at = NOW(), updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, app.candidate_id]);
  if (input.offer_id) await query(`UPDATE job_offers SET hired_staff_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, input.offer_id, staffId]);

  let invite: HireResult["invite"] = null;
  if (input.invite_role) {
    const orgId = ctx.orgId ?? (await queryOne<{ id: string }>(`SELECT id FROM organizations WHERE owner_user_id = $1 ORDER BY created_at ASC LIMIT 1`, [dataId]))?.id ?? null;
    if (orgId) {
      try {
        const created = await createInvite(orgId, { email: app.candidate_email, role: input.invite_role, invitedBy: ctx.actorId });
        await sendInviteEmail(dataId, created, { workspaceName: await orgName(dataId) });
        // Link the seat now; the staff ↔ login mapping resolves once the invite is accepted (membership becomes active).
        await query(`UPDATE staff_profiles SET membership_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2 AND membership_id IS NULL`, [dataId, staffId, created.membershipId]);
        invite = { membership_id: created.membershipId, email: created.email, role: created.role };
      } catch (err) {
        if (!(err instanceof AlreadyMemberError)) console.error("[recruiting] hire invite failed", err);
      }
    }
  }

  let checklistId: string | null = null;
  if (input.create_checklist !== false) {
    const cl = await createChecklist(
      dataId,
      { staff_id: staffId, kind: "onboarding", template_id: input.onboarding_template_id ?? posting.onboarding_template_id ?? null, anchor_date: input.start_date ?? undefined, source_offer_id: input.offer_id ?? null },
      ctx.actorId
    );
    checklistId = cl.id;
  }

  await logTimeline(dataId, applicationId, "hired", ctx.actorId, { staff_id: staffId, checklist_id: checklistId, invited: Boolean(invite) });
  void recordAudit({ dataId, userId: ctx.actorId }, { action: "candidate.hired", entity: "job_application", entityId: applicationId, after: { staff_id: staffId, posting_id: posting.id } });
  void emitEvent(dataId, { type: "candidate.hired", entity: "job_application", entityId: applicationId, data: { candidate_id: app.candidate_id, posting_id: posting.id, posting_title: posting.title, staff_id: staffId, start_date: input.start_date ?? null } });
  return { application_id: applicationId, staff_id: staffId, checklist_id: checklistId, invite };
}
