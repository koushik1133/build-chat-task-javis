import { randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { parseFields } from "@/lib/documents/templates";
import { getTemplate as getDocumentTemplate } from "@/lib/documents/templates";
import { extractMergeKeys, missingRequired } from "@/lib/documents/render";
import { formatMoney } from "@/lib/money/items";
import type { MergeField } from "@/lib/documents/types";
import { ContractError, assembleContractBody, isString, parseJsonArray } from "./pure";
import type { ClauseCreateSchema, ClausePatchSchema, ContractTemplateCreateSchema, ContractTemplatePatchSchema } from "./schemas";
import { CONTRACT_TYPES, CONTRACT_TYPE_LABELS, type ClauseDTO, type ContractDTO, type ContractTemplateDTO, type ContractType } from "./types";

/** Clause library + contract templates (ordered clauses with merge fields) and body assembly. */

type Ts = string | Date;
const iso = (v: Ts): string => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

/* ─── clauses ───────────────────────────────────────────────────────────── */

interface ClauseRow {
  id: string;
  title: string;
  category: string;
  body_md: string;
  fallback_positions: string | null;
  approved: boolean | null;
  archived_at: Ts | null;
  created_at: Ts;
  updated_at: Ts;
}
const CLAUSE_COLS = `id, title, category, body_md, fallback_positions, approved, archived_at, created_at, updated_at`;

function toClause(r: ClauseRow): ClauseDTO {
  return {
    id: r.id,
    title: r.title,
    category: r.category,
    body_md: r.body_md,
    fallback_positions: parseJsonArray(r.fallback_positions, isString),
    approved: Boolean(r.approved),
    archived: r.archived_at !== null,
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export async function listClauses(dataId: string, opts: { includeArchived?: boolean; q?: string | null; category?: string | null } = {}): Promise<ClauseDTO[]> {
  const params: unknown[] = [dataId];
  let where = `user_id = $1`;
  if (!opts.includeArchived) where += ` AND archived_at IS NULL`;
  if (opts.category) {
    params.push(opts.category);
    where += ` AND category = $${params.length}`;
  }
  if (opts.q?.trim()) {
    params.push(`%${opts.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where += ` AND (title ILIKE $${params.length} OR body_md ILIKE $${params.length})`;
  }
  const rows = await query<ClauseRow>(`SELECT ${CLAUSE_COLS} FROM contract_clauses WHERE ${where} ORDER BY category ASC, title ASC LIMIT 500`, params);
  return rows.map(toClause);
}

export async function getClause(dataId: string, id: string): Promise<ClauseDTO | null> {
  const row = await queryOne<ClauseRow>(`SELECT ${CLAUSE_COLS} FROM contract_clauses WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return row ? toClause(row) : null;
}

export async function createClause(dataId: string, input: z.infer<typeof ClauseCreateSchema>, actorId: string | null): Promise<ClauseDTO> {
  const id = randomUUID();
  const row = await queryOne<ClauseRow>(
    `INSERT INTO contract_clauses (id, user_id, title, category, body_md, fallback_positions, approved, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${CLAUSE_COLS}`,
    [id, dataId, input.title.trim(), (input.category ?? "general").trim().toLowerCase(), input.body_md.trim(), JSON.stringify(input.fallback_positions ?? []), input.approved ?? false, actorId]
  );
  if (!row) throw new Error("clause insert returned no row");
  void recordAudit({ dataId, userId: actorId }, { action: "contract_clause.created", entity: "contract_clause", entityId: id, after: { title: input.title, approved: input.approved ?? false } });
  return toClause(row);
}

export async function updateClause(dataId: string, id: string, patch: z.infer<typeof ClausePatchSchema>, actorId: string | null): Promise<ClauseDTO> {
  const sets: string[] = [];
  const values: unknown[] = [dataId, id];
  const set = (col: string, v: unknown) => {
    values.push(v);
    sets.push(`${col} = $${values.length}`);
  };
  if (patch.title !== undefined) set("title", patch.title.trim());
  if (patch.category !== undefined) set("category", patch.category.trim().toLowerCase());
  if (patch.body_md !== undefined) set("body_md", patch.body_md.trim());
  if (patch.fallback_positions !== undefined) set("fallback_positions", JSON.stringify(patch.fallback_positions));
  if (patch.approved !== undefined) set("approved", patch.approved);
  if (patch.archived !== undefined) sets.push(patch.archived ? "archived_at = NOW()" : "archived_at = NULL");
  if (sets.length === 0) {
    const c = await getClause(dataId, id);
    if (!c) throw new ContractError("Clause not found", 404, "not_found");
    return c;
  }
  sets.push("updated_at = NOW()");
  const row = await queryOne<ClauseRow>(`UPDATE contract_clauses SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2 RETURNING ${CLAUSE_COLS}`, values);
  if (!row) throw new ContractError("Clause not found", 404, "not_found");
  void recordAudit({ dataId, userId: actorId }, { action: "contract_clause.updated", entity: "contract_clause", entityId: id, after: { fields: Object.keys(patch) } });
  return toClause(row);
}

/* ─── templates ─────────────────────────────────────────────────────────── */

interface TemplateRow {
  id: string;
  name: string;
  contract_type: string;
  intro_md: string;
  clause_ids: string | null;
  document_template_id: string | null;
  fields: string | null;
  created_at: Ts;
  updated_at: Ts;
}
const TEMPLATE_COLS = `id, name, contract_type, intro_md, clause_ids, document_template_id, fields, created_at, updated_at`;

function toTemplate(r: TemplateRow): ContractTemplateDTO {
  return {
    id: r.id,
    name: r.name,
    contract_type: (CONTRACT_TYPES as readonly string[]).includes(r.contract_type) ? (r.contract_type as ContractType) : "other",
    intro_md: r.intro_md ?? "",
    clause_ids: parseJsonArray(r.clause_ids, isString),
    document_template_id: r.document_template_id,
    fields: parseFields(r.fields),
    created_at: iso(r.created_at),
    updated_at: iso(r.updated_at),
  };
}

export async function listContractTemplates(dataId: string): Promise<ContractTemplateDTO[]> {
  const rows = await query<TemplateRow>(`SELECT ${TEMPLATE_COLS} FROM contract_templates WHERE user_id = $1 ORDER BY name ASC LIMIT 200`, [dataId]);
  return rows.map(toTemplate);
}

export async function getContractTemplate(dataId: string, id: string): Promise<ContractTemplateDTO | null> {
  const row = await queryOne<TemplateRow>(`SELECT ${TEMPLATE_COLS} FROM contract_templates WHERE user_id = $1 AND id = $2`, [dataId, id]);
  return row ? toTemplate(row) : null;
}

async function assertTemplateRefs(dataId: string, clauseIds: string[] | undefined, docTemplateId: string | null | undefined): Promise<void> {
  if (clauseIds?.length) {
    const found = await query<{ id: string }>(`SELECT id FROM contract_clauses WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, clauseIds]);
    const have = new Set(found.map((f) => f.id));
    const missing = clauseIds.filter((c) => !have.has(c));
    if (missing.length) throw new ContractError(`Unknown clause ids: ${missing.slice(0, 5).join(", ")}`, 404, "not_found");
  }
  if (docTemplateId && !(await getDocumentTemplate(dataId, docTemplateId))) throw new ContractError("Document template not found", 404, "not_found");
}

export async function createContractTemplate(dataId: string, input: z.infer<typeof ContractTemplateCreateSchema>, actorId: string | null): Promise<ContractTemplateDTO> {
  await assertTemplateRefs(dataId, input.clause_ids, input.document_template_id);
  const id = randomUUID();
  const row = await queryOne<TemplateRow>(
    `INSERT INTO contract_templates (id, user_id, name, contract_type, intro_md, clause_ids, document_template_id, fields, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${TEMPLATE_COLS}`,
    [id, dataId, input.name.trim(), input.contract_type ?? "other", input.intro_md ?? "", JSON.stringify(input.clause_ids ?? []), input.document_template_id ?? null, JSON.stringify(input.fields ?? []), actorId]
  );
  if (!row) throw new Error("template insert returned no row");
  void recordAudit({ dataId, userId: actorId }, { action: "contract_template.created", entity: "contract_template", entityId: id, after: { name: input.name, clauses: input.clause_ids?.length ?? 0 } });
  return toTemplate(row);
}

export async function updateContractTemplate(dataId: string, id: string, patch: z.infer<typeof ContractTemplatePatchSchema>, actorId: string | null): Promise<ContractTemplateDTO> {
  await assertTemplateRefs(dataId, patch.clause_ids, patch.document_template_id);
  const sets: string[] = [];
  const values: unknown[] = [dataId, id];
  const set = (col: string, v: unknown) => {
    values.push(v);
    sets.push(`${col} = $${values.length}`);
  };
  if (patch.name !== undefined) set("name", patch.name.trim());
  if (patch.contract_type !== undefined) set("contract_type", patch.contract_type);
  if (patch.intro_md !== undefined) set("intro_md", patch.intro_md);
  if (patch.clause_ids !== undefined) set("clause_ids", JSON.stringify(patch.clause_ids));
  if (patch.document_template_id !== undefined) set("document_template_id", patch.document_template_id);
  if (patch.fields !== undefined) set("fields", JSON.stringify(patch.fields));
  if (sets.length === 0) {
    const t = await getContractTemplate(dataId, id);
    if (!t) throw new ContractError("Template not found", 404, "not_found");
    return t;
  }
  sets.push("updated_at = NOW()");
  const row = await queryOne<TemplateRow>(`UPDATE contract_templates SET ${sets.join(", ")} WHERE user_id = $1 AND id = $2 RETURNING ${TEMPLATE_COLS}`, values);
  if (!row) throw new ContractError("Template not found", 404, "not_found");
  void recordAudit({ dataId, userId: actorId }, { action: "contract_template.updated", entity: "contract_template", entityId: id });
  return toTemplate(row);
}

export async function deleteContractTemplate(dataId: string, id: string, actorId: string | null): Promise<boolean> {
  const rows = await query<{ id: string }>(`DELETE FROM contract_templates WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, id]);
  if (rows.length) void recordAudit({ dataId, userId: actorId }, { action: "contract_template.deleted", entity: "contract_template", entityId: id });
  return rows.length > 0;
}

/* ─── assembly ──────────────────────────────────────────────────────────── */

/** Merge values every contract fills automatically (`{{contract.*}}`, `{{counterparty.*}}`). */
export function contractMergeData(c: ContractDTO): Record<string, string> {
  return {
    "contract.number": c.number,
    "contract.title": c.title,
    "contract.type": CONTRACT_TYPE_LABELS[c.contract_type],
    "contract.value": formatMoney(c.value_minor, c.currency),
    "contract.start_date": c.start_date ?? "",
    "contract.end_date": c.end_date ?? "",
    "contract.renewal_term_months": c.renewal_term_months !== null ? String(c.renewal_term_months) : "",
    "contract.notice_period_days": c.notice_period_days !== null ? String(c.notice_period_days) : "",
    "contract.governing_law": c.governing_law ?? "",
    "counterparty.name": c.counterparty_name ?? "",
    "counterparty.email": c.counterparty_email ?? "",
  };
}

export interface AssembledDraft {
  body_md: string;
  fields: MergeField[];
  merge_keys: string[];
  clause_titles: string[];
  /** Clause ids in the template that are archived or missing (skipped). */
  skipped: string[];
}

/** Build the unrendered markdown body for a template: document-template preamble, intro, then clauses in order. */
export async function assembleTemplate(dataId: string, template: ContractTemplateDTO, title: string): Promise<AssembledDraft> {
  const clauses = template.clause_ids.length
    ? await query<ClauseRow>(`SELECT ${CLAUSE_COLS} FROM contract_clauses WHERE user_id = $1 AND id = ANY($2::text[]) AND archived_at IS NULL`, [dataId, template.clause_ids])
    : [];
  const byId = new Map(clauses.map((c) => [c.id, c]));
  const ordered = template.clause_ids.map((id) => byId.get(id)).filter((c): c is ClauseRow => Boolean(c));
  const skipped = template.clause_ids.filter((id) => !byId.has(id));
  let preamble = "";
  let fields: MergeField[] = [...template.fields];
  if (template.document_template_id) {
    const dt = await getDocumentTemplate(dataId, template.document_template_id);
    if (dt) {
      preamble = dt.body_md;
      const seen = new Set(fields.map((f) => f.key));
      for (const f of dt.fields) if (!seen.has(f.key)) fields.push(f);
    }
  }
  const intro = [preamble.trim(), template.intro_md.trim()].filter(Boolean).join("\n\n");
  const body_md = assembleContractBody(title, intro, ordered.map((c) => ({ title: c.title, body_md: c.body_md })));
  fields = fields.slice(0, 60);
  return { body_md, fields, merge_keys: extractMergeKeys(body_md), clause_titles: ordered.map((c) => c.title), skipped };
}

/** Required template fields still blank after defaults + contract values + caller data. */
export function missingTemplateFields(fields: MergeField[], data: Record<string, string>): string[] {
  return missingRequired(fields, data);
}
