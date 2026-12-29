import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { planGate } from "@/lib/plans/http";
import { query, queryOne } from "@/lib/dsql";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { parseContactLanguage } from "@/lib/crm/contact-language";
import { likePattern, phoneDigitsOf } from "@/lib/crm/phone-search";
import { emitEvent } from "@/lib/events/bus";
import { Timestamp } from "@/lib/validation/timestamp";
import { keysetClause, keysetOrder, normaliseCursor, page, parseListParams } from "@/lib/public-api/pagination";

/**
 * Normalise a tags value into a flat string[] so it is JSON-encoded exactly
 * once when stored (clients sometimes send an already-stringified array).
 */
function normaliseTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((t) => String(t).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((t) => String(t).trim()).filter(Boolean);
      } catch {
        // fall through to comma split
      }
    }
    return trimmed.split(",").map((t) => t.trim()).filter(Boolean);
  }
  return [];
}

const LastContact = z.union([z.iso.date(), Timestamp]);

/** DECIMAL(12,2) holds nothing larger. */
const MAX_DEAL_VALUE = 9_999_999_999.99;

/** What is wrong with the fields that were sent, in words for the person typing, or null. Fields left out are not checked. */
function contactProblem(f: Record<string, unknown>): string | null {
  if (f.full_name !== undefined && (typeof f.full_name !== "string" || !f.full_name.trim())) return "Enter the contact's name.";
  if (f.deal_value !== undefined && f.deal_value !== null) {
    // Saved values come back from the database as text ("100.00") and are sent again as they are.
    const n = typeof f.deal_value === "number" ? f.deal_value : typeof f.deal_value === "string" && f.deal_value.trim() ? Number(f.deal_value) : Number.NaN;
    if (!Number.isFinite(n) || Math.abs(n) > MAX_DEAL_VALUE) return "Enter the deal value as a number.";
  }
  if (f.lifecycle !== undefined && (typeof f.lifecycle !== "string" || !f.lifecycle.trim())) return "Choose a stage for this contact.";
  if (f.last_contact !== undefined && f.last_contact !== null && !LastContact.safeParse(f.last_contact).success) return "Enter the last contact as a date.";
  for (const k of ["invoice_reminders_opt_out", "receipt_emails_opt_out"]) {
    if (f[k] !== undefined && f[k] !== null && typeof f[k] !== "boolean") return `${k} must be true or false.`;
  }
  return null;
}

const invalid = (detail: string) => NextResponse.json({ error: "invalid_body", detail }, { status: 400 });
const notFound = () => NextResponse.json({ error: "not_found", detail: "This contact no longer exists. Refresh the page." }, { status: 404 });

async function readObject(req: NextRequest): Promise<Record<string, unknown> | null> {
  const body: unknown = await req.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

/**
 * GET /api/crm/contacts?q=&domain=&lifecycle=&cursor=&limit=
 *
 * `q` matches name, email and company, and a typed phone number by its digits ("+1 (555) 010-2030" finds 5550102030).
 * Keyset-paginated (created_at DESC, id DESC; see src/lib/public-api/pagination.ts).
 * Without `cursor`/`limit` the first page (50 rows) is returned together with
 * `next_cursor`, so existing callers keep working and can opt into paging.
 */
export async function GET(req: NextRequest) {
  try {
    let scope;
    try {
      scope = await requireScope({ area: "crm", edit: false });
    } catch (err) {
      return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }

    const url = new URL(req.url);
    const { searchParams } = url;
    const domain = searchParams.get("domain");
    const lifecycle = searchParams.get("lifecycle");
    const list = parseListParams(url, { limit: 50 });
    if (list.badCursor) return NextResponse.json({ error: "invalid cursor" }, { status: 400 });
    const search = list.q;

    let sql = `SELECT * FROM crm_contacts WHERE user_id = $1`;
    const params: unknown[] = [scope.dataId];

    if (domain) { sql += ` AND domain = $${params.length + 1}`; params.push(domain); }
    if (lifecycle) { sql += ` AND lifecycle = $${params.length + 1}`; params.push(lifecycle); }
    if (search) {
      const like = likePattern(search);
      const idx = params.length + 1;
      params.push(like, like, like);
      let match = `full_name ILIKE $${idx} OR email ILIKE $${idx + 1} OR company ILIKE $${idx + 2}`;
      // A number someone typed finds the contact however it was saved ("+1 (555) 010-2030" and "5550102030" are one phone).
      const digits = phoneDigitsOf(search);
      if (digits) {
        params.push(`%${digits}%`);
        match += ` OR regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g') LIKE $${params.length}`;
      }
      sql += ` AND (${match})`;
    }

    sql += keysetClause(list.cursor, params);
    sql += ` ORDER BY ${keysetOrder()} LIMIT ${list.limit + 1}`;

    const rows = await query<{ id: string; created_at: string | Date }>(sql, params);
    const pg = page(rows, list.limit, (r) => normaliseCursor(r));
    return NextResponse.json({ contacts: pg.data, next_cursor: pg.next_cursor });
  } catch (err: unknown) {
    console.error("[crm/contacts] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// POST /api/crm/contacts
export async function POST(req: NextRequest) {
  try {
    let scope;
    try {
      scope = await requireScope({ area: "crm", edit: true });
    } catch (err) {
      return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }

    const gate = await planGate(scope, { metric: "contacts" });
    if (gate) return gate;

    const body = await readObject(req);
    if (!body) return invalid("Send the contact as a JSON object.");
    const {
      full_name, email = null, phone = null, company = null, role = null,
      tags = [], lifecycle = "lead", notes = null, deal_value = 0, domain = "general", language = null, receipt_emails_opt_out = false
    } = body;
    if (language && !parseContactLanguage(language)) return NextResponse.json({ error: "unsupported language", detail: "That language is not supported." }, { status: 400 });

    if (typeof full_name !== "string" || !full_name.trim()) return NextResponse.json({ error: "full_name required", detail: "Enter the contact's name." }, { status: 400 });
    const problem = contactProblem(body) ?? (typeof domain === "string" ? null : "The domain must be text.");
    if (problem) return invalid(problem);

    const rows = await query(
      `INSERT INTO crm_contacts (user_id, domain, full_name, email, phone, company, role, tags, lifecycle, notes, deal_value, language)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       RETURNING *`,
      [scope.dataId, domain, full_name.trim(), email, phone, company, role, JSON.stringify(normaliseTags(tags)), lifecycle, notes, deal_value, parseContactLanguage(language)]
    );
    // Only written when switched on, so a database that has not got the column yet still takes every other new contact.
    if (receipt_emails_opt_out === true && rows[0]) {
      const withFlag = await query(`UPDATE crm_contacts SET receipt_emails_opt_out = TRUE WHERE id = $1 AND user_id = $2 RETURNING *`, [(rows[0] as { id: string }).id, scope.dataId]);
      if (withFlag[0]) rows[0] = withFlag[0];
    }
    if (rows[0]) void emitEvent(scope.dataId, { type: "crm.contact.created", entity: "crm_contact", entityId: String((rows[0] as { id: string }).id), data: { lifecycle } });
    return NextResponse.json({ contact: rows[0] }, { status: 201 });
  } catch (err: unknown) {
    console.error("[crm/contacts] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// PATCH /api/crm/contacts — update a contact
export async function PATCH(req: NextRequest) {
  try {
    let scope;
    try {
      scope = await requireScope({ area: "crm", edit: true });
    } catch (err) {
      return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }

    const body = await readObject(req);
    if (!body) return invalid("Send the changes as a JSON object.");
    const { id, ...updates } = body;
    if (!id) return NextResponse.json({ error: "id required", detail: "Say which contact to change." }, { status: 400 });
    const problem = contactProblem(updates);
    if (problem) return invalid(problem);

    const allowed = ["full_name", "email", "phone", "company", "role", "tags", "lifecycle", "notes", "deal_value", "last_contact", "tax_number", "billing_address", "invoice_reminders_opt_out", "receipt_emails_opt_out", "language"];
    if (updates.language && !parseContactLanguage(updates.language)) return NextResponse.json({ error: "unsupported language", detail: "That language is not supported." }, { status: 400 });
    const fields: string[] = [];
    const values: unknown[] = [];

    for (const [k, v] of Object.entries(updates)) {
      if (allowed.includes(k)) {
        fields.push(`${k} = $${values.length + 1}`);
        values.push(k === "full_name" ? String(v).trim() : k === "language" ? parseContactLanguage(v) : k === "tags" ? JSON.stringify(normaliseTags(v)) : k === "billing_address" && v && typeof v === "object" ? JSON.stringify(v) : v);
      }
    }

    if (!fields.length) return NextResponse.json({ error: "Nothing to update" }, { status: 400 });

    const prevLifecycle = typeof updates.lifecycle === "string"
      ? (await queryOne<{ lifecycle: string }>(`SELECT lifecycle FROM crm_contacts WHERE id = $1 AND user_id = $2`, [id, scope.dataId]).catch(() => null))?.lifecycle ?? null
      : null;

    fields.push(`updated_at = now()`);
    values.push(id, scope.dataId);

    const sql = `UPDATE crm_contacts SET ${fields.join(", ")} WHERE id = $${values.length - 1} AND user_id = $${values.length} RETURNING *`;
    const rows = await query(sql, values);
    if (!rows[0]) return notFound();
    if (prevLifecycle !== null && prevLifecycle !== updates.lifecycle) void emitEvent(scope.dataId, { type: "crm.contact.stage_changed", entity: "crm_contact", entityId: String(id), data: { from: prevLifecycle, to: updates.lifecycle } });
    return NextResponse.json({ contact: rows[0] });
  } catch (err: unknown) {
    console.error("[crm/contacts] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// DELETE /api/crm/contacts?id=xxx
export async function DELETE(req: NextRequest) {
  try {
    let scope;
    try {
      scope = await requireScope({ area: "crm", edit: true });
    } catch (err) {
      return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }

    const id = new URL(req.url).searchParams.get("id");
    if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

    const gone = await query(`DELETE FROM crm_contacts WHERE id = $1 AND user_id = $2 RETURNING id`, [id, scope.dataId]);
    if (gone.length === 0) return notFound();
    return NextResponse.json({ ok: true });
  } catch (err: unknown) {
    console.error("[crm/contacts] error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
