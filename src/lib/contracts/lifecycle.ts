import { query, queryOne } from "@/lib/dsql";
import { recordAudit, listAudit, type AuditRow } from "@/lib/audit";
import { emitEvent } from "@/lib/events/bus";
import { createDocument, getDocument, mergeDefaults, replaceSigners } from "@/lib/documents/documents";
import { sendForSignature } from "@/lib/documents/signing";
import { createSchedule, getSchedule, updateSchedule } from "@/lib/money/recurring";
import { submitForApproval, listApprovalSteps, ruleForContract, type SubmitResult } from "./approvals";
import { assembleTemplate, contractMergeData, getContractTemplate, missingTemplateFields } from "./clauses";
import { listObligations, syncSystemObligations } from "./obligations";
import { ContractError, assertTransition, compareDates, inForceStatus, renewalTerm, todayIso } from "./pure";
import type { ContractCreateInput } from "./schemas";
import {
  CONTRACT_COLS,
  SQL_NOW,
  bodyHash,
  createContract,
  listVersions,
  moveStatus,
  requireContract,
  recordVersion,
  toContractDto,
  type ContractRow,
} from "./store";
import type { BillingKind, ContractDTO, ContractStatus, ContractType } from "./types";

/**
 * Lifecycle: document generation from templates, approval submission, send
 * for e-signature through the documents signing flow, signature sync,
 * activation, renewal / expiry, termination, billing links and quote origin.
 */

type Signer = { name: string; email: string; role?: string | null };

function documentContactId(c: ContractDTO): string | null {
  return (c.counterparty_kind === "customer" || c.counterparty_kind === "partner") && c.counterparty_id ? c.counterparty_id : null;
}

function defaultSigners(c: ContractDTO): Signer[] {
  return c.counterparty_email ? [{ name: c.counterparty_name ?? "Counterparty", email: c.counterparty_email, role: "counterparty" }] : [];
}

/* ─── document ─────────────────────────────────────────────────────────── */

/** Assemble a contract template (clauses + merge fields) into a draft document and make it the contract's current version. */
export async function generateDocument(dataId: string, contractId: string, templateId: string, opts: { merge_data?: Record<string, string>; signers?: Signer[] }, actorId: string | null): Promise<{ contract: ContractDTO; document_id: string; missing_merge: string[]; skipped_clauses: string[] }> {
  const c = await requireContract(dataId, contractId);
  if (c.status !== "draft") throw new ContractError("Documents can only be regenerated while the contract is a draft (reopen it first)", 409, "frozen");
  const template = await getContractTemplate(dataId, templateId);
  if (!template) throw new ContractError("Contract template not found", 404, "not_found");
  const draft = await assembleTemplate(dataId, template, c.title);
  const contactId = documentContactId(c);
  const merge: Record<string, string> = { ...(await mergeDefaults(dataId, contactId)), ...contractMergeData(c), ...(opts.merge_data ?? {}) };
  const missing = missingTemplateFields(draft.fields, merge);
  if (missing.length) throw new ContractError(`Missing required fields: ${missing.join(", ")}`, 422, "missing_fields");
  const doc = await createDocument(
    dataId,
    {
      title: `${c.number} ${c.title}`.slice(0, 200),
      kind: c.contract_type === "nda" ? "nda" : "contract",
      body_md: draft.body_md,
      merge_data: merge,
      contact_id: contactId,
      quote_id: c.quote_id,
      signing_order: "parallel",
      signers: opts.signers?.length ? opts.signers : defaultSigners(c),
    },
    actorId
  );
  await query(`UPDATE contracts SET document_id = $3, template_id = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, contractId, doc.id, template.id]);
  const fresh = await requireContract(dataId, contractId);
  await recordVersion(dataId, fresh, "draft", doc.body_md, actorId);
  const unresolved = draft.merge_keys.filter((k) => !(merge[k] ?? "").trim());
  void recordAudit({ dataId, userId: actorId }, { action: "contract.document_generated", entity: "contract", entityId: contractId, after: { document_id: doc.id, template: template.name, clauses: draft.clause_titles.length, unresolved } });
  return { contract: await requireContract(dataId, contractId), document_id: doc.id, missing_merge: unresolved, skipped_clauses: draft.skipped };
}

/** Use an existing (draft) document — e.g. an AI draft or an uploaded third-party paper typed in — as the contract body. */
export async function attachDocument(dataId: string, contractId: string, documentId: string, actorId: string | null): Promise<ContractDTO> {
  const c = await requireContract(dataId, contractId);
  if (c.status !== "draft") throw new ContractError("Attach a document while the contract is a draft", 409, "frozen");
  const doc = await getDocument(dataId, documentId);
  if (!doc) throw new ContractError("Document not found", 404, "not_found");
  if (doc.status !== "draft") throw new ContractError("Only a draft document can become a contract body");
  await query(`UPDATE contracts SET document_id = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, contractId, documentId]);
  const fresh = await requireContract(dataId, contractId);
  await recordVersion(dataId, fresh, "draft", doc.body_md, actorId);
  void recordAudit({ dataId, userId: actorId }, { action: "contract.document_attached", entity: "contract", entityId: contractId, after: { document_id: documentId } });
  return requireContract(dataId, contractId);
}

/** The latest version snapshot must match the live document body (no edits slipped in after approval). */
async function latestVersionHash(dataId: string, contractId: string): Promise<string | null> {
  const v = await queryOne<{ body_hash: string | null }>(`SELECT body_hash FROM contract_versions WHERE user_id = $1 AND contract_id = $2 ORDER BY version DESC LIMIT 1`, [dataId, contractId]);
  return v?.body_hash ?? null;
}

/** Snapshot the document if it changed since the last version, then route through the approval rules. */
export async function submitContract(dataId: string, contractId: string, actorId: string | null): Promise<SubmitResult> {
  const c = await requireContract(dataId, contractId);
  if (c.document_id) {
    const doc = await getDocument(dataId, c.document_id);
    if (doc && bodyHash(doc.body_md) !== (await latestVersionHash(dataId, contractId))) await recordVersion(dataId, c, "draft", doc.body_md, actorId);
  }
  return submitForApproval(dataId, contractId, actorId);
}

/* ─── send / sign ──────────────────────────────────────────────────────── */

export async function sendContract(dataId: string, contractId: string, opts: { message?: string | null; expires_in_days?: number | null; signers?: Signer[] }, actorId: string | null): Promise<{ contract: ContractDTO; notified: Array<{ email: string }> }> {
  const c = await requireContract(dataId, contractId);
  if (c.status === "draft" || c.status === "in_review") throw new ContractError("This contract has not been approved yet; submit it for approval first", 409, "approval_required");
  assertTransition(c.status, "sent");
  if (!c.document_id) throw new ContractError("The contract has no document to send");
  const doc = await getDocument(dataId, c.document_id);
  if (!doc) throw new ContractError("The contract document no longer exists", 404, "not_found");
  if (doc.status !== "draft") throw new ContractError(`The contract document is already ${doc.status}`, 409, "document_not_draft");
  const latest = await latestVersionHash(dataId, contractId);
  if (latest && latest !== bodyHash(doc.body_md)) throw new ContractError("The document changed after approval; reopen and resubmit the contract", 409, "changed_after_approval");
  if (opts.signers?.length) await replaceSigners(dataId, doc.id, opts.signers);
  else if (doc.signers.length === 0) {
    const def = defaultSigners(c);
    if (def.length === 0) throw new ContractError("Add a counterparty email or signers before sending");
    await replaceSigners(dataId, doc.id, def);
  }
  const out = await sendForSignature(dataId, doc.id, { message: opts.message ?? null, expires_in_days: opts.expires_in_days ?? null }, actorId, { fromContract: true });
  const moved = await moveStatus(dataId, contractId, ["approved"], "sent");
  if (!moved) throw new ContractError("Contract changed while sending; reload", 409, "conflict");
  await recordVersion(dataId, moved, "sent", out.document.body_md, actorId);
  void recordAudit({ dataId, userId: actorId }, { action: "contract.sent", entity: "contract", entityId: contractId, after: { document_id: doc.id, signers: out.notified.map((n) => n.email) } });
  return { contract: await requireContract(dataId, contractId), notified: out.notified.map((n) => ({ email: n.email })) };
}

/** signed/renewed → active once the term has started. */
export async function activateIfStarted(dataId: string, c: ContractDTO, now: Date = new Date()): Promise<ContractDTO> {
  if (c.status !== "signed" && c.status !== "renewed") return c;
  const target = inForceStatus(c.start_date, todayIso(now), c.status);
  if (target !== "active") return c;
  const moved = await moveStatus(dataId, c.id, [c.status], "active", c.status === "signed" ? { activated_at: SQL_NOW } : {});
  if (moved) void recordAudit({ dataId, userId: null }, { action: "contract.activated", entity: "contract", entityId: c.id, after: { start_date: c.start_date } });
  return moved ?? c;
}

/**
 * Pull the signing outcome from the linked document: signed → contract
 * signed (`contract.signed`) then active when started; declined / void /
 * expired → back to draft so it can be fixed and resubmitted.
 */
export async function syncSignature(dataId: string, contractId: string, now: Date = new Date()): Promise<ContractDTO> {
  const c = await requireContract(dataId, contractId);
  if (c.status !== "sent" || !c.document_id) return c;
  const doc = await getDocument(dataId, c.document_id);
  if (!doc) return c;
  if (doc.status === "signed") {
    const moved = await moveStatus(dataId, contractId, ["sent"], "signed", { signed_at: doc.completed_at ?? new Date().toISOString() });
    if (!moved) return requireContract(dataId, contractId);
    void emitEvent(dataId, {
      type: "contract.signed",
      entity: "contract",
      entityId: contractId,
      data: { number: moved.number, title: moved.title, document_id: doc.id, signed_pdf_hash: doc.signed_pdf_hash, counterparty: moved.counterparty_name, start_date: moved.start_date, end_date: moved.end_date },
    });
    void recordAudit({ dataId, userId: null }, { action: "contract.signed", entity: "contract", entityId: contractId, after: { document_id: doc.id, signed_pdf_hash: doc.signed_pdf_hash } });
    await syncSystemObligations(dataId, moved);
    return activateIfStarted(dataId, moved, now);
  }
  if (doc.status === "declined" || doc.status === "void" || doc.status === "expired") {
    const moved = await moveStatus(dataId, contractId, ["sent"], "draft", { approval_status: "none" });
    void recordAudit({ dataId, userId: null }, { action: "contract.signature_failed", entity: "contract", entityId: contractId, after: { document_status: doc.status } });
    return moved ?? requireContract(dataId, contractId);
  }
  return c;
}

/** Cron: sync every org's out-for-signature contracts whose document has finished. */
export async function syncPendingSignatures(limit = 100, now: Date = new Date()): Promise<{ synced: number }> {
  const rows = await query<{ id: string; user_id: string }>(
    `SELECT c.id, c.user_id FROM contracts c JOIN documents d ON d.id = c.document_id AND d.user_id = c.user_id
      WHERE c.status = 'sent' AND d.status = ANY($1::text[]) ORDER BY c.updated_at ASC LIMIT $2`,
    [["signed", "declined", "void", "expired"], Math.min(Math.max(limit, 1), 1000)]
  );
  let synced = 0;
  for (const r of rows) {
    const after = await syncSignature(r.user_id, r.id, now).catch((err) => {
      console.error("[contracts] sync failed", err);
      return null;
    });
    if (after && after.status !== "sent") synced++;
  }
  return { synced };
}

/* ─── renewal / expiry / termination ───────────────────────────────────── */

export interface RenewOptions {
  term_months?: number | null;
  value_minor?: number | null;
  note?: string | null;
  now?: Date;
  system?: boolean;
}

/**
 * Renew into the next term: new version (renewal) with the new dates, system
 * key dates regenerated, status `active` when the new term has already
 * started (expired contracts) or `renewed` while the current term runs out.
 */
export async function renewContract(dataId: string, contractId: string, opts: RenewOptions, actorId: string | null): Promise<ContractDTO> {
  const c = await requireContract(dataId, contractId);
  if (c.status !== "active" && c.status !== "expired") throw new ContractError(`Only active or expired contracts can be renewed (this one is ${c.status.replace("_", " ")})`, 409, "invalid_transition");
  if (!c.end_date) throw new ContractError("Set an end date before renewing");
  const months = opts.term_months ?? c.renewal_term_months ?? 12;
  const term = renewalTerm(c.end_date, months);
  const today = todayIso(opts.now);
  const target: ContractStatus = compareDates(term.start_date, today) <= 0 ? "active" : "renewed";
  assertTransition(c.status, target);
  const value = opts.value_minor ?? c.value_minor;
  const row = await queryOne<ContractRow>(
    `UPDATE contracts SET status = $5, start_date = $6, end_date = $7, value_minor = $8, renewal_count = renewal_count + 1, expired_at = NULL, updated_at = NOW()
      WHERE user_id = $1 AND id = $2 AND status = $3 AND end_date = $4::date RETURNING ${CONTRACT_COLS}`,
    [dataId, contractId, c.status, c.end_date, target, term.start_date, term.end_date, value]
  );
  if (!row) throw new ContractError("Contract changed while renewing; reload", 409, "conflict");
  const renewed = toContractDto(row);
  await recordVersion(dataId, renewed, "renewal", null, actorId, { start_date: term.start_date, end_date: term.end_date, value_minor: value });
  await syncSystemObligations(dataId, renewed);
  if (renewed.billing_kind === "schedule" && renewed.billing_ref_id) {
    // Extend the billing schedule to the new term; one that already ran out is restarted on its cadence.
    const s = await getSchedule(dataId, renewed.billing_ref_id).catch(() => null);
    if (s) {
      const endAt = new Date(`${term.end_date}T23:59:59.000Z`).toISOString();
      const patch = s.status === "ended" ? { end_at: endAt, status: "active" as const, next_run_at: s.next_run_at } : { end_at: endAt };
      await updateSchedule(dataId, s.id, patch).catch((err) => console.error("[contracts] schedule extend failed", err));
    }
  }
  void recordAudit({ dataId, userId: actorId }, { action: "contract.renewed", entity: "contract", entityId: contractId, after: { start_date: term.start_date, end_date: term.end_date, months, value_minor: value, system: Boolean(opts.system), note: opts.note ?? null } });
  return requireContract(dataId, contractId);
}

/** Decide not to renew: auto-renew off, key dates switched to an expiry reminder. */
export async function letExpire(dataId: string, contractId: string, actorId: string | null): Promise<ContractDTO> {
  const c = await requireContract(dataId, contractId);
  if (!["signed", "active", "renewed"].includes(c.status)) throw new ContractError("Only contracts in force can be set to expire", 409, "invalid_transition");
  await query(`UPDATE contracts SET auto_renew = FALSE, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, contractId]);
  const fresh = await requireContract(dataId, contractId);
  await syncSystemObligations(dataId, fresh);
  void recordAudit({ dataId, userId: actorId }, { action: "contract.let_expire", entity: "contract", entityId: contractId, after: { end_date: c.end_date } });
  return fresh;
}

export async function terminateContract(dataId: string, contractId: string, input: { reason: string; effective_date?: string | null }, actorId: string | null): Promise<ContractDTO> {
  const c = await requireContract(dataId, contractId);
  assertTransition(c.status, "terminated");
  const extra: Record<string, unknown> = { terminated_at: SQL_NOW, termination_reason: input.reason.trim(), auto_renew: false };
  if (input.effective_date) extra.end_date = input.effective_date;
  const moved = await moveStatus(dataId, contractId, [c.status], "terminated", extra);
  if (!moved) throw new ContractError("Contract changed while terminating; reload", 409, "conflict");
  await query(`UPDATE contract_obligations SET status = 'waived', updated_at = NOW() WHERE user_id = $1 AND contract_id = $2 AND status = 'open'`, [dataId, contractId]);
  if (moved.billing_kind === "schedule" && moved.billing_ref_id) {
    const s = await getSchedule(dataId, moved.billing_ref_id).catch(() => null);
    if (s && s.status === "active") await updateSchedule(dataId, s.id, { status: "paused" }).catch((err) => console.error("[contracts] schedule pause failed", err));
  }
  void recordAudit({ dataId, userId: actorId }, { action: "contract.terminated", entity: "contract", entityId: contractId, after: { reason: input.reason, effective_date: input.effective_date ?? null, billing_paused: moved.billing_kind === "schedule" } });
  return moved;
}

/** Cron: activate started terms, auto-renew or expire contracts past their end date. */
export async function rollTerms(limit = 200, now: Date = new Date()): Promise<{ activated: number; renewed: number; expired: number }> {
  const today = todayIso(now);
  const out = { activated: 0, renewed: 0, expired: 0 };
  const starting = await query<ContractRow & { user_id: string }>(
    `SELECT user_id, ${CONTRACT_COLS} FROM contracts WHERE status = ANY($1::text[]) AND (start_date IS NULL OR start_date <= $2::date) LIMIT $3`,
    [["signed", "renewed"], today, Math.min(Math.max(limit, 1), 1000)]
  );
  for (const r of starting) {
    const after = await activateIfStarted(r.user_id, toContractDto(r), now).catch(() => null);
    if (after?.status === "active") out.activated++;
  }
  const ending = await query<ContractRow & { user_id: string }>(
    `SELECT user_id, ${CONTRACT_COLS} FROM contracts WHERE status = 'active' AND end_date IS NOT NULL AND end_date < $1::date ORDER BY end_date ASC LIMIT $2`,
    [today, Math.min(Math.max(limit, 1), 1000)]
  );
  for (const r of ending) {
    const c = toContractDto(r);
    try {
      if (c.auto_renew) {
        await renewContract(r.user_id, c.id, { now, system: true }, null);
        out.renewed++;
      } else {
        const moved = await moveStatus(r.user_id, c.id, ["active"], "expired", { expired_at: SQL_NOW });
        if (!moved) continue;
        await query(`UPDATE contract_obligations SET status = 'done', updated_at = NOW() WHERE user_id = $1 AND contract_id = $2 AND source = 'system' AND status = 'open'`, [r.user_id, c.id]);
        void emitEvent(r.user_id, { type: "contract.expired", entity: "contract", entityId: c.id, data: { number: c.number, title: c.title, end_date: c.end_date, counterparty: c.counterparty_name } });
        void recordAudit({ dataId: r.user_id, userId: null }, { action: "contract.expired", entity: "contract", entityId: c.id, after: { end_date: c.end_date } });
        out.expired++;
      }
    } catch (err) {
      console.error("[contracts] roll term failed", err);
    }
  }
  return out;
}

/* ─── billing ──────────────────────────────────────────────────────────── */

export async function linkBilling(dataId: string, contractId: string, kind: BillingKind | null, refId: string | null, actorId: string | null): Promise<ContractDTO> {
  await requireContract(dataId, contractId);
  if ((kind === null) !== (refId === null)) throw new ContractError("billing_kind and billing_ref_id go together");
  if (kind === "schedule" && refId && !(await getSchedule(dataId, refId))) throw new ContractError("Recurring schedule not found", 404, "not_found");
  if (kind === "membership" && refId) {
    const s = await queryOne<{ id: string }>(`SELECT id FROM customer_subscriptions WHERE user_id = $1 AND id = $2`, [dataId, refId]);
    if (!s) throw new ContractError("Membership subscription not found", 404, "not_found");
  }
  await query(`UPDATE contracts SET billing_kind = $3, billing_ref_id = $4, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, contractId, kind, refId]);
  void recordAudit({ dataId, userId: actorId }, { action: "contract.billing_linked", entity: "contract", entityId: contractId, after: { billing_kind: kind, billing_ref_id: refId } });
  return requireContract(dataId, contractId);
}

/** Create a recurring invoice schedule for the contract term and link it. */
export async function createBillingSchedule(dataId: string, contractId: string, input: { amount_minor: number; interval: "weekly" | "monthly" | "quarterly" | "yearly"; auto_send: boolean }, actorId: string | null, now: Date = new Date()): Promise<ContractDTO> {
  const c = await requireContract(dataId, contractId);
  if (c.counterparty_kind !== "customer") throw new ContractError("Recurring invoices are for customer contracts");
  if (c.billing_ref_id) throw new ContractError("This contract already has billing linked; unlink it first", 409, "already_linked");
  const today = todayIso(now);
  const first = c.start_date && compareDates(c.start_date, today) > 0 ? c.start_date : today;
  const schedule = await createSchedule(dataId, {
    name: `${c.number} ${c.title}`.slice(0, 120),
    contact_id: c.counterparty_id,
    items: [{ description: `${c.title} (${c.number})`.slice(0, 500), qty: 1, unit_minor: input.amount_minor, tax_rate_bp: 0 }],
    currency: c.currency,
    interval: input.interval,
    interval_count: 1,
    next_run_at: new Date(`${first}T09:00:00.000Z`).toISOString(),
    end_at: c.end_date ? new Date(`${c.end_date}T23:59:59.000Z`).toISOString() : null,
    auto_send: input.auto_send,
    notes: `Billing for contract ${c.number}`,
  });
  return linkBilling(dataId, contractId, "schedule", schedule.id, actorId);
}

/* ─── origin: accepted quote ───────────────────────────────────────────── */

export async function createFromQuote(dataId: string, input: { quote_id: string; title?: string; contract_type?: ContractType; start_date?: string | null; term_months?: number | null }, actorId: string | null): Promise<ContractDTO> {
  const q = await queryOne<{ id: string; number: string; status: string; contact_id: string | null; currency: string; total_minor: number | string }>(
    `SELECT id, number, status, contact_id, currency, total_minor FROM quotes WHERE user_id = $1 AND id = $2`,
    [dataId, input.quote_id]
  );
  if (!q) throw new ContractError("Quote not found", 404, "not_found");
  if (q.status !== "accepted") throw new ContractError("Only accepted quotes can become contracts", 409, "quote_not_accepted");
  const existing = await queryOne<{ id: string }>(`SELECT id FROM contracts WHERE user_id = $1 AND quote_id = $2 LIMIT 1`, [dataId, q.id]);
  if (existing) throw new ContractError("A contract already exists for this quote", 409, "duplicate");
  if (!q.contact_id) throw new ContractError("The quote has no contact");
  const payload: ContractCreateInput = {
    title: input.title ?? `Agreement for quote ${q.number}`,
    counterparty_kind: "customer",
    counterparty_id: q.contact_id,
    contract_type: input.contract_type ?? "service_agreement",
    value_minor: Number(q.total_minor),
    currency: q.currency,
    start_date: input.start_date ?? null,
    term_months: input.term_months ?? null,
    quote_id: q.id,
  };
  return createContract(dataId, payload, actorId);
}

/* ─── detail bundle ────────────────────────────────────────────────────── */

export interface RelatedInvoice {
  id: string;
  number: string;
  status: string;
  total_minor: number;
  currency: string;
  created_at: string;
}

export async function relatedInvoices(dataId: string, c: ContractDTO): Promise<RelatedInvoice[]> {
  const parts: string[] = [];
  const params: unknown[] = [dataId];
  if (c.billing_kind === "schedule" && c.billing_ref_id) {
    params.push(c.billing_ref_id);
    parts.push(`schedule_id = $${params.length}`);
  }
  if (c.billing_kind === "membership" && c.billing_ref_id) {
    params.push(c.billing_ref_id);
    parts.push(`id IN (SELECT invoice_id FROM subscription_charges WHERE user_id = $1 AND subscription_id = $${params.length} AND invoice_id IS NOT NULL)`);
  }
  if (c.quote_id) {
    params.push(c.quote_id);
    parts.push(`quote_id = $${params.length}`);
  }
  if (parts.length === 0) return [];
  const rows = await query<{ id: string; number: string; status: string; total_minor: number | string; currency: string; created_at: string | Date }>(
    `SELECT id, number, status, total_minor, currency, created_at FROM invoices WHERE user_id = $1 AND (${parts.join(" OR ")}) ORDER BY created_at DESC LIMIT 50`,
    params
  ).catch(() => []);
  return rows.map((r) => ({ ...r, total_minor: Number(r.total_minor), created_at: new Date(r.created_at).toISOString() }));
}

export async function contractDetail(dataId: string, contractId: string, now: Date = new Date()) {
  let contract = await requireContract(dataId, contractId);
  if (contract.status === "sent") contract = await syncSignature(dataId, contractId, now);
  else if (contract.status === "signed" || contract.status === "renewed") contract = await activateIfStarted(dataId, contract, now);
  const [versions, approvals, obligations, invoices, children, rule, activity, doc, quote] = await Promise.all([
    listVersions(dataId, contractId),
    listApprovalSteps(dataId, contractId),
    listObligations(dataId, contractId),
    relatedInvoices(dataId, contract),
    query<ContractRow>(`SELECT ${CONTRACT_COLS} FROM contracts WHERE user_id = $1 AND parent_id = $2 ORDER BY created_at ASC LIMIT 100`, [dataId, contractId]).then((rows) => rows.map(toContractDto)),
    contract.status === "draft" ? ruleForContract(dataId, contract) : Promise.resolve(null),
    listAudit(dataId, { entity: "contract", entityId: contractId, limit: 50 }).catch((): AuditRow[] => []),
    contract.document_id ? getDocument(dataId, contract.document_id) : Promise.resolve(null),
    contract.quote_id ? queryOne<{ id: string; number: string; status: string; total_minor: number | string; currency: string }>(`SELECT id, number, status, total_minor, currency FROM quotes WHERE user_id = $1 AND id = $2`, [dataId, contract.quote_id]) : Promise.resolve(null),
  ]);
  return {
    contract,
    versions,
    approvals,
    approval_rule: rule ? { id: rule.id, name: rule.name, approvers: rule.approver_user_ids } : null,
    obligations,
    invoices,
    quote: quote ? { ...quote, total_minor: Number(quote.total_minor) } : null,
    children: children.map((x) => ({ id: x.id, number: x.number, title: x.title, status: x.status, contract_type: x.contract_type })),
    document: doc
      ? { id: doc.id, title: doc.title, status: doc.status, pdf_hash: doc.pdf_hash, signed_pdf_hash: doc.signed_pdf_hash, completed_at: doc.completed_at, signers: doc.signers.map((s) => ({ name: s.name, email: s.email, status: s.status, signed_at: s.signed_at })) }
      : null,
    activity: activity.map((a) => ({ id: a.id, action: a.action, actor_id: a.actor_id, actor_email: a.actor_email, created_at: new Date(a.created_at).toISOString(), diff: a.diff })),
  };
}
export type ContractDetail = Awaited<ReturnType<typeof contractDetail>>;
