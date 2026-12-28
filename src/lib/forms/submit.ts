import { createHash, randomUUID } from "crypto";
import { query, queryOne, transaction, withRetry } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { captureContactLanguage } from "@/lib/crm/contact-language";
import { deleteAttachment, uploadAttachment } from "@/lib/attachments/store";
import { deliverInAppNow, enqueueNotification } from "@/lib/notifications/outbox";
import { recordConsent } from "@/lib/privacy/consent";
import type { ConsentPurpose } from "@/lib/privacy/constants";
import { FormError } from "./errors";
import { bumpStat, getForm, parseRecord } from "./store";
import { answerText, cleanParams, contactFacts, validateAnswers, type Answers, type ContactFacts, type FileAnswer, type FormDTO } from "./types";

/**
 * A public submission: validate, match or create the contact, store, then run
 * the form's follow-up. The address on the form is unverified, so a contact
 * that already exists is linked and never written to: anyone can type someone
 * else's email.
 */

export interface SubmitFile {
  key: string;
  fileName: string;
  declaredType: string | null;
  bytes: Buffer;
}

export interface SubmitInput {
  submitKey: string;
  answers: Record<string, unknown>;
  params: unknown;
  files: SubmitFile[];
  ip: string | null;
  userAgent: string | null;
  language: string | null;
}

export interface SubmitResult {
  id: string;
  duplicate: boolean;
}

function keyHash(facts: ContactFacts): string | null {
  const raw = facts.email ? `e:${facts.email.toLowerCase()}` : facts.phone ? `p:${facts.phone.replace(/\D/g, "")}` : null;
  return raw ? createHash("sha256").update(raw, "utf8").digest("hex") : null;
}

async function findContact(dataId: string, facts: ContactFacts): Promise<string | null> {
  const row = facts.email
    ? await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND LOWER(email) = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, facts.email.toLowerCase()])
    : await queryOne<{ id: string }>(`SELECT id FROM crm_contacts WHERE user_id = $1 AND regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') = $2 AND deleted_at IS NULL ORDER BY created_at ASC LIMIT 1`, [dataId, (facts.phone ?? "").replace(/\D/g, "")]);
  return row?.id ?? null;
}

/**
 * The contact for these details, created when there is none. The key row makes
 * two submissions with one new address agree on a single contact.
 */
export async function intakeContact(dataId: string, facts: ContactFacts, opts: { tags: string[]; source: string }): Promise<{ id: string; created: boolean } | null> {
  const hash = keyHash(facts);
  if (!hash) return null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const existing = await findContact(dataId, facts);
    if (existing) return { id: existing, created: false };
    const id = randomUUID();
    let created = false;
    await withRetry(() =>
      transaction(async (c) => {
        created = false;
        const held = await c.query<{ contact_id: string }>(`SELECT contact_id FROM form_contact_keys WHERE user_id = $1 AND key_hash = $2`, [dataId, hash]);
        const old = held.rows[0]?.contact_id;
        // A key whose contact was since removed is taken over; a live one belongs to the submission that got there first.
        const claim = old
          ? await c.query(`UPDATE form_contact_keys SET contact_id = $3 WHERE user_id = $1 AND key_hash = $2 AND contact_id = $4 AND NOT EXISTS (SELECT 1 FROM crm_contacts WHERE user_id = $1 AND id = $4 AND deleted_at IS NULL AND (email IS NOT NULL OR phone IS NOT NULL)) RETURNING contact_id`, [dataId, hash, id, old])
          : await c.query(`INSERT INTO form_contact_keys (user_id, key_hash, contact_id) VALUES ($1, $2, $3) ON CONFLICT (user_id, key_hash) DO NOTHING RETURNING contact_id`, [dataId, hash, id]);
        if (claim.rows.length === 0) return;
        const name = facts.full_name ?? facts.email?.split("@")[0] ?? facts.phone ?? "New lead";
        await c.query(
          `INSERT INTO crm_contacts (id, user_id, domain, full_name, email, phone, company, role, tags, lifecycle, notes, last_contact) VALUES ($1, $2, 'general', $3, $4, $5, $6, $7, $8, 'lead', NULL, NOW())`,
          [id, dataId, name.slice(0, 200), facts.email, facts.phone, facts.company, facts.role, JSON.stringify([...new Set(["form", ...opts.tags])])]
        );
        created = true;
      })
    );
    if (created) {
      void emitEvent(dataId, { type: "crm.contact.created", entity: "contact", entityId: id, data: { source: opts.source, lifecycle: "lead" } });
      return { id, created: true };
    }
    const winner = await queryOne<{ id: string }>(`SELECT c.id FROM form_contact_keys k JOIN crm_contacts c ON c.id = k.contact_id AND c.user_id = k.user_id AND c.deleted_at IS NULL WHERE k.user_id = $1 AND k.key_hash = $2`, [dataId, hash]);
    if (winner) return { id: winner.id, created: false };
  }
  throw new FormError(409, "Please try again");
}

export async function submitForm(dataId: string, form: FormDTO, input: SubmitInput): Promise<SubmitResult> {
  const fileFields = new Map(form.definition.steps.flatMap((s) => s.fields).filter((f) => f.type === "file").map((f) => [f.key, f]));
  const files = input.files.filter((f) => fileFields.has(f.key) && f.bytes.length > 0);
  const checked = validateAnswers(form.definition, input.answers, new Set(files.map((f) => f.key)));
  if (!checked.ok) throw new FormError(400, "Please check the highlighted answers", { field_errors: checked.errors });

  const prior = await queryOne<{ id: string }>(`SELECT id FROM form_submissions WHERE form_id = $1 AND submit_key = $2`, [form.id, input.submitKey]);
  if (prior) return { id: prior.id, duplicate: true };

  const id = randomUUID();
  const uploaded: string[] = [];
  const stored: Record<string, Answers[string] | FileAnswer> = { ...checked.answers };
  const drop = async () => {
    for (const a of uploaded) await deleteAttachment(dataId, a, null).catch(() => undefined);
  };
  try {
    for (const f of files) {
      const att = await uploadAttachment(dataId, { entityKind: "form_submission", entityId: id, fileName: f.fileName, declaredType: f.declaredType, bytes: f.bytes, visibility: "internal", uploadedBy: null });
      uploaded.push(att.id);
      stored[f.key] = { attachment_id: att.id, name: att.file_name };
    }
    const facts = contactFacts(form.definition, checked.answers);
    const contact = await intakeContact(dataId, facts, { tags: form.settings.tags, source: "form" });
    const row = await withRetry(() =>
      queryOne<{ id: string }>(
        `INSERT INTO form_submissions (id, user_id, form_id, submit_key, contact_id, contact_created, email, answers, utm) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (form_id, submit_key) DO NOTHING RETURNING id`,
        [id, dataId, form.id, input.submitKey, contact?.id ?? null, contact?.created ?? false, facts.email, JSON.stringify(stored), JSON.stringify(cleanParams(form.definition, input.params))]
      )
    );
    if (!row) {
      await drop();
      const other = await queryOne<{ id: string }>(`SELECT id FROM form_submissions WHERE form_id = $1 AND submit_key = $2`, [form.id, input.submitKey]);
      return { id: other?.id ?? id, duplicate: true };
    }
    if (contact && contact.created) await captureContactLanguage(dataId, contact.id, input.language);
    void emitEvent(dataId, { type: "form.submitted", entity: "form_submission", entityId: id, data: { form_id: form.id, form_name: form.name, contact_id: contact?.id ?? null, contact_created: contact?.created ?? false } });
    await bumpStat(dataId, form.id, "submissions");
  } catch (err) {
    await drop();
    throw err;
  }
  await runSubmissionActions(dataId, id, { ip: input.ip, userAgent: input.userAgent }).catch((err: unknown) => console.error("[forms] follow-up failed, it will be retried:", err));
  return { id, duplicate: false };
}

/* ---------- follow-up ---------- */

type StepState = { state: "started" | "done" | "failed" | "skipped"; id?: string | null };

interface SubmissionForActions {
  id: string;
  form_id: string;
  contact_id: string | null;
  contact_created: boolean;
  email: string | null;
  answers: string;
  result: string;
}

const PURPOSES: Partial<Record<string, ConsentPurpose>> = { marketing_email: "marketing_email", marketing_sms: "marketing_sms", marketing_voice: "marketing_voice", terms: "transactional" };
const MAX_ATTEMPTS = 5;

function summary(form: FormDTO, answers: Answers): string {
  return form.definition.steps
    .flatMap((s) => s.fields)
    .filter((f) => answers[f.key] !== undefined && f.type !== "consent")
    .map((f) => `${f.label}: ${answerText(answers[f.key])}`)
    .join("\n")
    .slice(0, 8000);
}

/**
 * Run a submission's follow-up once. A step is marked before it runs and never
 * runs twice, so a crash can lose a follow-up task but never creates two.
 * Consent is the exception: it is safe to write again, so it is retried.
 */
export async function runSubmissionActions(dataId: string, submissionId: string, ctx: { ip?: string | null; userAgent?: string | null } = {}): Promise<boolean> {
  const row = await withRetry(() =>
    queryOne<SubmissionForActions>(
      `UPDATE form_submissions SET actions_claimed_at = NOW(), actions_attempts = actions_attempts + 1
        WHERE user_id = $1 AND id = $2 AND actions_status = 'pending' AND (actions_claimed_at IS NULL OR actions_claimed_at < NOW() - INTERVAL '10 minutes')
        RETURNING id, form_id, contact_id, contact_created, email, answers, result`,
      [dataId, submissionId]
    )
  );
  if (!row) return false;
  const form = await getForm(dataId, row.form_id);
  const result: Record<string, StepState> = {};
  for (const [k, v] of Object.entries(parseRecord(row.result))) result[k] = v as StepState;
  const save = (status?: "done") => query(`UPDATE form_submissions SET result = $3${status ? ", actions_status = 'done'" : ""} WHERE user_id = $1 AND id = $2`, [dataId, submissionId, JSON.stringify(result)]);
  if (!form) {
    await save("done");
    return true;
  }
  const answers = Object.fromEntries(Object.entries(parseRecord(row.answers)).filter((e): e is [string, Answers[string]] => typeof e[1] !== "object" || Array.isArray(e[1]))) as Answers;
  const step = async (name: string, run: () => Promise<string | null | false>) => {
    if (result[name]) return;
    result[name] = { state: "started" };
    await save();
    try {
      const id = await run();
      result[name] = id === false ? { state: "skipped" } : { state: "done", id };
    } catch (err) {
      console.error(`[forms] ${name} for ${submissionId} failed:`, err instanceof Error ? err.message : err);
      result[name] = { state: "failed" };
    }
    await save();
  };

  // Consent first: the sequence below checks it. Someone else may have typed an existing contact's address,
  // so consent only reaches the contact when this submission created it; otherwise it stays with the submission.
  const granted = form.definition.steps.flatMap((s) => s.fields).filter((f) => f.type === "consent" && answers[f.key] === true);
  if (granted.length && result.consent?.state !== "done") {
    const subject = row.contact_created && row.contact_id ? ({ kind: "contact", id: row.contact_id } as const) : ({ kind: "form_submission", id: row.id } as const);
    for (const f of granted) {
      const purpose = PURPOSES[f.purpose ?? ""];
      if (purpose) await recordConsent(dataId, subject, purpose, "granted", "form", { ip: ctx.ip ?? null, ua: ctx.userAgent ?? null, text: f.label, text_version: `form:${form.id}:${form.updated_at}` });
    }
    result.consent = { state: "done", id: null };
    await save();
  }

  const a = form.settings.actions;
  const text = summary(form, answers);
  const facts = contactFacts(form.definition, answers);
  const who = facts.full_name ?? facts.email ?? facts.phone ?? "Someone";
  if (form.settings.notify) await step("notify", async () => {
    const id = await enqueueNotification(dataId, { channel: "in_app", recipient: dataId, subject: `New answer: ${form.name}`, body: `${who} sent the form.`, data: { kind: "form_submitted", category: "system", form_id: form.id, submission_id: row.id, href: `/sales?tab=forms&form=${form.id}`, url: `/sales?tab=forms&form=${form.id}` } });
    await deliverInAppNow(dataId, id);
    return id;
  });
  const ticket = a.ticket;
  if (ticket)
    await step("ticket", async () => {
      const { createTicket } = await import("@/lib/helpdesk/tickets");
      return (await createTicket(dataId, { subject: `${form.name}: ${who}`, body: text || "(no answers)", priority: ticket.priority, source: "widget", contact_id: row.contact_id, requester_email: facts.email, requester_name: facts.full_name })).id;
    });
  const task = a.task;
  if (task)
    await step("task", async () => {
      const { createTask } = await import("@/lib/tasks/store");
      return String((await createTask(dataId, { title: `Follow up: ${who} (${form.name})`.slice(0, 300), due_at: new Date(Date.now() + task.due_days * 86_400_000).toISOString(), assignee_id: task.assignee_id }, "form")).id);
    });
  const deal = a.deal;
  if (deal)
    await step("deal", async () => {
      const { createDeal } = await import("@/lib/sales/deals");
      return (await createDeal(dataId, { title: `${who} (${form.name})`.slice(0, 200), contact_id: row.contact_id, pipeline_id: deal.pipeline_id, stage_id: deal.stage_id, value_minor: 0 }, { actorId: null, source: "form", sourceId: row.id })).id;
    });
  const sequenceId = a.sequence_id;
  const contactId = row.contact_id;
  if (sequenceId && contactId)
    await step("sequence", async () => {
      const { enroll } = await import("@/lib/marketing/sequences");
      // Every send re-checks consent, so joining alone can never mail someone who did not agree.
      const r = await enroll(dataId, sequenceId, contactId, "form");
      return r.ok ? r.enrollment.id : false;
    });
  if (contactId)
    await step("score", async () => {
      const { scoreContacts } = await import("@/lib/sales/scoring");
      const r = await scoreContacts(dataId, [contactId]);
      return r.scored ? null : false;
    });
  await save("done");
  return true;
}

/** Background: submissions whose follow-up did not finish. */
export async function retrySubmissionActions(limit = 50): Promise<number> {
  const rows = await query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM form_submissions WHERE actions_status = 'pending' AND created_at < NOW() - INTERVAL '2 minutes' AND (actions_claimed_at IS NULL OR actions_claimed_at < NOW() - INTERVAL '10 minutes') ORDER BY created_at ASC LIMIT $1`,
    [Math.min(Math.max(limit, 1), 200)]
  );
  let n = 0;
  for (const r of rows) {
    const given = await queryOne<{ id: string }>(`UPDATE form_submissions SET actions_status = 'failed' WHERE id = $1 AND user_id = $2 AND actions_status = 'pending' AND actions_attempts >= $3 RETURNING id`, [r.id, r.user_id, MAX_ATTEMPTS]);
    if (given) continue;
    if (await runSubmissionActions(r.user_id, r.id).catch(() => false)) n++;
  }
  return n;
}
