import { randomUUID } from "crypto";
import { query } from "@/lib/dsql";
import { parseContactLanguage } from "@/lib/crm/contact-language";
import type { Area } from "@/lib/auth/roles";
import { getWorkspaceCurrency } from "@/lib/money/workspace-currency";
import { OPENING_STOCK_NOTE } from "@/lib/ledger/rules";
import { parseOptionValues } from "@/lib/inventory/options.shared";
import { localDay, workspaceTimezone } from "@/lib/tasks/repeat";
import { TASK_PRIORITIES } from "@/lib/tasks/store";
import { choiceKey, importChoiceRows, isChoiceRow, OPTION_FIELDS, rowChoices, wholeStock } from "./product-options";

/**
 * Import targets: what a CSV can land in, which fields exist, how rows are
 * de-duplicated and how a normalised row is inserted.
 *
 * Normalised values (see run.ts): strings are trimmed, money is an integer in
 * minor units, percentages are basis points (18% = 1800), dates/datetimes are ISO strings, booleans are booleans, tags
 * are string arrays. Each target's `insert` adapts that to its own columns.
 */

export type FieldType = "string" | "email" | "phone" | "number" | "money" | "percent" | "date" | "datetime" | "boolean" | "enum" | "tags";

export interface ImportField {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  /** Allowed values for `enum` fields (case-insensitive match). */
  values?: string[];
  /** Header names (normalised) that mean this field. */
  synonyms: string[];
  description?: string;
  /** Other words for a value of an `enum` field (lower case → value). */
  aliases?: Record<string, string>;
  /** For `datetime`: a time in the file is the workspace's own clock, and a bare date means the end of that day. */
  localTime?: boolean;
  /** Never guessed from a heading that merely resembles it. */
  exactHeaderOnly?: boolean;
}

export type NormalisedRow = Record<string, string | number | boolean | string[] | null>;

export interface ImportTarget {
  key: ImportTargetKey;
  label: string;
  description: string;
  table: string;
  area: Area;
  fields: ImportField[];
  /** At least one of these fields must end up with a value on every row (e.g. a name, or a first and last name). */
  requireOneOf?: { fields: string[]; label: string };
  /** Fill derived values after coercion and before validation (join first and last name). */
  prepare?(row: NormalisedRow, context?: unknown, warn?: (field: string, message: string) => void): void;
  /** Looked up once per import and handed to `prepare` (who works here, the time zone). */
  context?(dataId: string): Promise<unknown>;
  /** Field keys whose combined value identifies a duplicate. Blank → not de-duplicated. */
  dedupeKey: string[];
  /** What a duplicate is judged by, in plain words. Without it the field keys are shown. */
  dedupeLabel?: string;
  /** More keys that count as a duplicate when they are already saved. Not compared within the file. */
  alsoExisting?(row: NormalisedRow): string[];
  /** Used when the dedupe fields are blank, so the same file imported twice does not add the same rows again. */
  fallbackKey?: { label: string; of(row: NormalisedRow): string | null };
  /** Existing dedupe keys for the workspace (lower-cased, joined by "|"). */
  existingKeys(dataId: string): Promise<Set<string>>;
  /** Insert one or more normalised rows. Throws on failure. */
  insert(dataId: string, rows: NormalisedRow[]): Promise<void>;
}

export const IMPORT_TARGET_KEYS = ["crm_contacts", "leads", "tasks", "products", "expenses"] as const;
export type ImportTargetKey = (typeof IMPORT_TARGET_KEYS)[number];

export function isImportTargetKey(v: unknown): v is ImportTargetKey {
  return typeof v === "string" && (IMPORT_TARGET_KEYS as readonly string[]).includes(v);
}

/** Sentinel site id for leads that did not come from a published site. */
export const IMPORTED_LEADS_SITE_ID = "00000000-0000-0000-0000-000000000000";

const s = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

const plain = (v: unknown): string => String(v ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/** A contact with no email is the same person when name and phone digits both match. */
export function contactPhoneKey(name: unknown, phone: unknown): string | null {
  const digits = String(phone ?? "").replace(/\D/g, "");
  return digits && plain(name) ? `tel:${digits}|${plain(name)}` : null;
}

/** A product with no SKU is the same item when name, kind and selling price all match. */
export function productNameKey(name: unknown, kind: unknown, priceMinor: unknown): string | null {
  return plain(name) ? `name:${plain(name)}|${plain(kind) || "product"}|${Math.max(0, Number(priceMinor) || 0)}` : null;
}
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const plainTitle = (v: unknown): string => String(v ?? "").trim().toLowerCase();

/** Run a multi-row INSERT in chunks. `cols` excludes user_id, which is prepended. */
async function insertRows(table: string, cols: string[], values: unknown[][], chunk = 100): Promise<void> {
  for (let i = 0; i < values.length; i += chunk) {
    const slice = values.slice(i, i + chunk);
    const placeholders: string[] = [];
    const flat: unknown[] = [];
    let p = 1;
    for (const row of slice) {
      placeholders.push(`(${row.map(() => `$${p++}`).join(",")})`);
      flat.push(...row);
    }
    await query(`INSERT INTO ${table} (${cols.join(",")}) VALUES ${placeholders.join(",")}`, flat);
  }
}

/** A full name wins; otherwise first and last name are joined ("Ada", "Lovelace" → "Ada Lovelace"). Empty parts are skipped. */
export function joinName(full: unknown, first: unknown, last: unknown): string | null {
  const f = s(full);
  if (f) return f;
  const joined = [s(first), s(last)].filter(Boolean).join(" ");
  return joined || null;
}

const contacts: ImportTarget = {
  key: "crm_contacts",
  label: "Contacts",
  description: "People and companies in the CRM.",
  table: "crm_contacts",
  area: "crm",
  dedupeKey: ["email"],
  fallbackKey: { label: "name+phone", of: (row) => contactPhoneKey(row.full_name, row.phone) },
  fields: [
    { key: "full_name", label: "Full name", type: "string", synonyms: ["name", "full name", "contact", "contact name", "person", "customer", "customer name", "client", "client name"], description: "Or map First name and Last name; they are joined for you." },
    { key: "first_name", label: "First name", type: "string", synonyms: ["first name", "first", "given name", "forename", "fname"] },
    { key: "last_name", label: "Last name", type: "string", synonyms: ["last name", "last", "surname", "family name", "lname"] },
    { key: "email", label: "Email", type: "email", synonyms: ["email", "e-mail", "email address", "mail"] },
    { key: "phone", label: "Phone", type: "phone", synonyms: ["phone", "telephone", "mobile", "cell", "phone number", "tel"] },
    { key: "company", label: "Company", type: "string", synonyms: ["company", "company name", "organisation", "organization", "organisation name", "organization name", "business", "business name", "account", "employer"] },
    { key: "role", label: "Role / title", type: "string", synonyms: ["role", "title", "job title", "position"] },
    {
      key: "lifecycle",
      label: "Lifecycle stage",
      type: "enum",
      values: ["lead", "prospect", "customer", "churned", "donor", "patient", "student"],
      synonyms: ["lifecycle", "stage", "status", "type", "lifecycle stage"],
    },
    { key: "tags", label: "Tags", type: "tags", synonyms: ["tags", "labels", "categories", "segments"] },
    { key: "deal_value", label: "Deal value", type: "money", synonyms: ["deal value", "value", "amount", "deal", "revenue", "deal size"] },
    { key: "last_contact", label: "Last contacted", type: "datetime", synonyms: ["last contact", "last contacted", "last touch", "last activity"] },
    { key: "language", label: "Language", type: "string", synonyms: ["language", "lang", "locale", "preferred language"], description: "Code (fr, pt-BR) or name (French, Français). Unknown languages are left blank." },
    { key: "notes", label: "Notes", type: "string", synonyms: ["notes", "note", "memo", "comments", "comment", "description", "remarks", "internal notes"] },
  ],
  requireOneOf: { fields: ["full_name", "first_name", "last_name"], label: "Name" },
  prepare(row) {
    row.full_name = joinName(row.full_name, row.first_name, row.last_name);
  },
  async existingKeys(dataId) {
    const rows = await query<{ email: string | null; full_name: string | null; phone: string | null }>(
      `SELECT email, full_name, phone FROM crm_contacts WHERE user_id = $1 AND (email IS NOT NULL OR phone IS NOT NULL) AND deleted_at IS NULL`,
      [dataId]
    );
    const keys = rows.flatMap((r) => [plain(r.email), contactPhoneKey(r.full_name, r.phone)]);
    return new Set(keys.filter((k): k is string => Boolean(k)));
  },
  async insert(dataId, rows) {
    await insertRows(
      "crm_contacts",
      ["user_id", "domain", "full_name", "email", "phone", "company", "role", "tags", "lifecycle", "notes", "deal_value", "last_contact", "language"],
      rows.map((r) => [
        dataId,
        "general",
        s(r.full_name) ?? "(unnamed)",
        s(r.email)?.toLowerCase() ?? null,
        s(r.phone),
        s(r.company),
        s(r.role),
        JSON.stringify(Array.isArray(r.tags) ? r.tags : []),
        s(r.lifecycle) ?? "lead",
        s(r.notes),
        // crm_contacts.deal_value is NUMERIC(12,2) in major units.
        n(r.deal_value) !== null ? (n(r.deal_value) as number) / 100 : 0,
        s(r.last_contact),
        parseContactLanguage(r.language),
      ])
    );
  },
};

const leads: ImportTarget = {
  key: "leads",
  label: "Leads",
  description: "Inbound leads for the Lead Inbox.",
  table: "site_leads",
  area: "leads",
  dedupeKey: ["email"],
  fields: [
    { key: "name", label: "Name", type: "string", synonyms: ["name", "full name", "contact", "lead", "lead name"] },
    { key: "email", label: "Email", type: "email", required: true, synonyms: ["email", "e-mail", "email address"] },
    { key: "phone", label: "Phone", type: "phone", synonyms: ["phone", "telephone", "mobile", "phone number"] },
    { key: "company", label: "Company", type: "string", synonyms: ["company", "organisation", "organization", "business"] },
    { key: "message", label: "Message", type: "string", synonyms: ["message", "notes", "enquiry", "inquiry", "comments", "details"] },
    { key: "source", label: "Source", type: "string", synonyms: ["source", "channel", "origin", "campaign", "utm source"] },
    {
      key: "status",
      label: "Status",
      type: "enum",
      values: ["new", "contacted", "qualified", "won", "lost"],
      synonyms: ["status", "stage", "state"],
    },
    { key: "created_at", label: "Received at", type: "datetime", synonyms: ["created", "created at", "date", "received", "submitted", "timestamp"] },
  ],
  async existingKeys(dataId) {
    const rows = await query<{ data: string }>(`SELECT data FROM site_leads WHERE user_id = $1`, [dataId]);
    const keys = new Set<string>();
    for (const r of rows) {
      try {
        const d = JSON.parse(r.data) as { email?: unknown };
        if (typeof d.email === "string" && d.email.trim()) keys.add(d.email.trim().toLowerCase());
      } catch {
        /* ignore malformed rows */
      }
    }
    return keys;
  },
  async insert(dataId, rows) {
    await insertRows(
      "site_leads",
      ["id", "site_id", "user_id", "data", "status", "created_at"],
      rows.map((r) => [
        randomUUID(),
        IMPORTED_LEADS_SITE_ID,
        dataId,
        JSON.stringify({
          name: s(r.name),
          email: s(r.email)?.toLowerCase() ?? null,
          phone: s(r.phone),
          company: s(r.company),
          message: s(r.message),
          source: s(r.source) ?? "import",
        }),
        s(r.status) ?? "new",
        s(r.created_at) ?? new Date().toISOString(),
      ])
    );
  },
};

/** What `prepare` needs to know about the workspace for a list of tasks. */
export interface TaskImportContext {
  timezone: string;
  /** Lower-case email → user id of everyone who can be given a task. */
  members: Map<string, string>;
}

async function loadTaskContext(dataId: string): Promise<TaskImportContext> {
  const [timezone, people, staff] = await Promise.all([
    workspaceTimezone(dataId),
    query<{ user_id: string; email: string | null }>(
      `SELECT m.user_id, m.invited_email AS email FROM memberships m JOIN organizations o ON o.id = m.org_id
        WHERE o.owner_user_id = $1 AND m.status = 'active' AND m.user_id IS NOT NULL`,
      [dataId]
    ).catch(() => []),
    // The owner was never invited, so their address is known only from the staff list.
    query<{ user_id: string; email: string | null }>(
      `SELECT m.user_id, s.email FROM staff_profiles s JOIN memberships m ON m.id = s.membership_id JOIN organizations o ON o.id = m.org_id
        WHERE s.user_id = $1 AND o.owner_user_id = $1 AND m.status = 'active' AND m.user_id IS NOT NULL`,
      [dataId]
    ).catch(() => []),
  ]);
  const members = new Map<string, string>();
  for (const p of [...people, ...staff]) {
    const email = plain(p.email);
    if (email && !members.has(email)) members.set(email, p.user_id);
  }
  return { timezone, members };
}

const tasks: ImportTarget = {
  key: "tasks",
  label: "Tasks",
  description: "To-dos for the Tasks board.",
  table: "tasks",
  area: "tasks",
  // due_day is worked out in prepare: the calendar day, so a different time of day is still the same task.
  dedupeKey: ["title", "due_day"],
  dedupeLabel: "title and due date",
  fields: [
    { key: "title", label: "Title", type: "string", required: true, synonyms: ["title", "task", "name", "summary", "subject", "todo", "to do", "item"] },
    { key: "done", label: "Done", type: "boolean", synonyms: ["done", "completed", "complete", "finished", "status", "checked"] },
    { key: "due_at", label: "Due", type: "datetime", localTime: true, synonyms: ["due", "due date", "due at", "due on", "due by", "deadline"], description: "A date without a time is due at the end of that day." },
    {
      key: "priority",
      label: "Priority",
      type: "enum",
      values: [...TASK_PRIORITIES],
      aliases: { medium: "normal", med: "normal", standard: "normal", default: "normal", none: "normal", minor: "low", lowest: "low", major: "high", important: "high", highest: "urgent", critical: "urgent", blocker: "urgent", asap: "urgent", p0: "urgent", p1: "urgent", p2: "high", p3: "normal", p4: "low" },
      synonyms: ["priority", "importance", "urgency"],
    },
    { key: "assignee", label: "Assignee email", type: "string", synonyms: ["assignee", "assignee email", "assigned to", "owner", "responsible"], description: "The email of someone in your workspace. Anyone else is left out and the task stays unassigned." },
    { key: "created_at", label: "Created at", type: "datetime", synonyms: ["created", "created at", "date", "added"] },
  ],
  context: loadTaskContext,
  prepare(row, context, warn) {
    const c = context as TaskImportContext | undefined;
    const due = s(row.due_at);
    row.due_day = due ? localDay(new Date(due), c?.timezone ?? "UTC") : null;
    const who = s(row.assignee);
    row.assignee_id = who ? c?.members.get(who.toLowerCase()) ?? null : null;
    if (who && !row.assignee_id) warn?.("assignee", `Nobody in your workspace has the email "${who.slice(0, 100)}". The task is left unassigned.`);
  },
  alsoExisting(row) {
    const title = plainTitle(row.title);
    // Tasks imported before due dates were read have none, so a dated row matches one of those too. A row without a due
    // date matches any task of that name, as it always has.
    return [s(row.due_day) ? `${title}|` : `${title}|*`];
  },
  async existingKeys(dataId) {
    const timezone = await workspaceTimezone(dataId);
    const rows = await query<{ title: string; due_at?: string | Date | null }>(`SELECT title, due_at FROM tasks WHERE user_id = $1 AND deleted_at IS NULL`, [dataId]);
    return new Set(rows.flatMap((r) => [`${plainTitle(r.title)}|${r.due_at ? localDay(new Date(r.due_at), timezone) : ""}`, `${plainTitle(r.title)}|*`]));
  },
  async insert(dataId, rows) {
    // One statement per batch: if a second one failed, the row-by-row retry would add the first group again.
    const now = new Date().toISOString();
    await insertRows(
      "tasks",
      ["user_id", "title", "done", "created_at", "due_at", "priority", "assignee_id"],
      rows.map((r) => [dataId, s(r.title) ?? "(untitled)", r.done === true, s(r.created_at) ?? now, s(r.due_at), s(r.priority) ?? "normal", s(r.assignee_id)])
    );
  },
};

const products: ImportTarget = {
  key: "products",
  label: "Products & services",
  description: "Catalogue items with prices and stock.",
  table: "products",
  area: "billing",
  dedupeKey: ["sku"],
  // A row for one choice of a product (size, colour …) is known by the product's name and its choices.
  fallbackKey: {
    label: "name+kind+price",
    of: (row) => (isChoiceRow(row) ? choiceKey(row.name, rowChoices(row).map((c) => c.value)) : productNameKey(row.name, row.kind, row.unit_price_minor)),
  },
  fields: [
    { key: "sku", label: "SKU", type: "string", synonyms: ["sku", "code", "product code", "item code", "part number", "id"] },
    { key: "name", label: "Name", type: "string", required: true, synonyms: ["name", "product", "product name", "item", "title", "service"] },
    { key: "kind", label: "Kind", type: "enum", values: ["product", "service"], synonyms: ["kind", "type"] },
    { key: "unit_price_minor", label: "Selling price", type: "money", synonyms: ["price", "selling price", "sell price", "sale price", "retail price", "unit price", "amount", "rate"], description: "What a customer pays." },
    { key: "tax_rate_bp", label: "Tax rate (%)", type: "percent", synonyms: ["tax rate", "tax", "tax percent", "tax percentage", "vat", "vat rate", "gst", "gst rate", "sales tax"], description: "As a percent, for example 18 or 7.5. Leave blank for no tax." },
    { key: "cost_minor", label: "Cost", type: "money", synonyms: ["cost", "unit cost", "cost price", "buy price", "buying price", "purchase price", "wholesale", "wholesale price"], description: "What it costs you. Used for margin and the value of your stock." },
    { key: "currency", label: "Currency", type: "string", synonyms: ["currency", "ccy", "currency code"] },
    { key: "stock_on_hand", label: "Stock on hand", type: "number", synonyms: ["stock", "stock on hand", "quantity", "qty", "inventory", "on hand", "in stock"], description: "When given, stock tracking is switched on and the quantity is recorded as opening stock." },
    { key: "reorder_point", label: "Reorder level", type: "number", synonyms: ["reorder level", "reorder point", "reorder", "low stock", "min stock", "minimum stock", "par level"] },
    { key: "barcode", label: "Barcode", type: "string", synonyms: ["barcode", "bar code", "ean", "upc", "gtin", "isbn"], description: "What the till scanner reads. One product per barcode." },
    { key: "pos_category", label: "Till category", type: "string", synonyms: ["category", "till category", "department", "product group"], description: "The tab it sits under at the till." },
    ...OPTION_FIELDS,
  ],
  async existingKeys(dataId) {
    const rows = await query<{ id?: string; parent_id?: string | null; option_values?: string | null; sku: string | null; name: string | null; kind: string | null; unit_price_minor: string | number | null; deleted_at: string | null }>(
      `SELECT id, parent_id, option_values, sku, name, kind, unit_price_minor, deleted_at FROM products WHERE user_id = $1`,
      [dataId]
    );
    const nameOf = new Map(rows.map((r) => [r.id, r.name]));
    // A deleted product still holds its SKU, but its name is free to be imported again.
    const keys = rows.flatMap((r) => [
      plain(r.sku),
      r.deleted_at ? null : r.parent_id ? choiceKey(nameOf.get(r.parent_id), Object.values(parseOptionValues(r.option_values) ?? {})) : productNameKey(r.name, r.kind, r.unit_price_minor),
    ]);
    return new Set(keys.filter((k): k is string => Boolean(k)));
  },
  async insert(dataId, all) {
    const fallback = await getWorkspaceCurrency(dataId);
    const rows = all.filter((r) => !isChoiceRow(r));
    const plans = rows.map((r) => productPlan(r, fallback));
    const ids = plans.map(() => randomUUID());
    // A scanner must land on one product. Thrown before anything is written; the caller retries row by row, so only the clash is refused.
    const codes = plans.flatMap((p) => (p.barcode ? [p.barcode] : []));
    if (codes.length) {
      const taken = await query<{ barcode: string; name: string }>(`SELECT barcode, name FROM products WHERE user_id = $1 AND barcode = ANY($2::text[]) AND deleted_at IS NULL LIMIT 1`, [dataId, codes]);
      if (taken[0]) throw new Error(`Barcode ${taken[0].barcode} is already on "${taken[0].name}"`);
      const twice = codes.find((c, i) => codes.indexOf(c) !== i);
      if (twice) throw new Error(`Barcode ${twice} is on two rows`);
    }
    if (plans.length) await insertRows(
      "products",
      ["id", "user_id", "sku", "name", "kind", "unit_price_minor", "cost_minor", "currency", "track_stock", "stock_on_hand", "reorder_point", "barcode", "pos_category", "tax_rate_bp"],
      plans.map((p, i) => [ids[i], dataId, p.sku, p.name, p.kind, p.price, p.cost, p.currency, p.track, p.qty, p.reorder, p.barcode, p.category, p.taxBp])
    );
    // The opening quantity is a real stock movement, so the books carry it as the owner's stock (never as income).
    const opening = plans.flatMap((p, i) => (p.track && p.qty > 0 ? [[randomUUID(), dataId, ids[i], "receive", p.qty, "manual", null, OPENING_STOCK_NOTE]] : []));
    if (opening.length) {
      try {
        await insertRows("stock_movements", ["id", "user_id", "product_id", "kind", "qty", "ref_kind", "ref_id", "note"], opening);
      } catch (err) {
        // The caller retries a failed batch row by row. Without this the products above would stay and be inserted a
        // second time, leaving duplicate products (and stock) behind.
        await query(`DELETE FROM products WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, ids]).catch(() => undefined);
        throw err;
      }
    }
    const choices = all.filter(isChoiceRow);
    if (choices.length === 0) return;
    try {
      await importChoiceRows(
        dataId,
        choices.map((r) => {
          const p = productPlan(r, fallback);
          return { name: p.name, choices: rowChoices(r), sku: p.sku, barcode: p.barcode, price: p.price, cost: p.cost, stock: wholeStock(r), reorder: p.reorder, kind: p.kind, currency: p.currency, taxBp: p.taxBp, category: p.category };
        })
      );
    } catch (err) {
      // The same rows will be tried one at a time: take back the plain products so they are not added twice.
      if (ids.length) {
        await query(`DELETE FROM stock_movements WHERE user_id = $1 AND product_id = ANY($2::text[])`, [dataId, ids]).catch(() => undefined);
        await query(`DELETE FROM products WHERE user_id = $1 AND id = ANY($2::text[])`, [dataId, ids]).catch(() => undefined);
      }
      throw err;
    }
  },
};

/** What one imported product row becomes: a quantity switches stock tracking on (goods only), and money is never negative. */
export function productPlan(r: NormalisedRow, fallbackCurrency: string) {
  const kind = s(r.kind) ?? "product";
  const given = n(r.stock_on_hand);
  const track = kind === "product" && given !== null;
  return {
    sku: s(r.sku),
    name: s(r.name) ?? "(unnamed)",
    kind,
    price: Math.max(0, n(r.unit_price_minor) ?? 0),
    cost: Math.max(0, n(r.cost_minor) ?? 0),
    currency: (s(r.currency) ?? fallbackCurrency).toUpperCase().slice(0, 3),
    track,
    qty: track ? Math.max(0, Math.round(given as number)) : 0,
    reorder: Math.max(0, Math.round(n(r.reorder_point) ?? 0)),
    barcode: s(r.barcode)?.slice(0, 100) ?? null,
    category: s(r.pos_category)?.slice(0, 60) ?? null,
    taxBp: Math.min(10_000, Math.max(0, Math.round(n(r.tax_rate_bp) ?? 0))),
  };
}

/** YYYY-MM-DD from whatever pg returned for a date/timestamp column. */
export function isoDay(v: string | Date | null | undefined): string {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? "" : v.toISOString().slice(0, 10);
  return String(v ?? "").slice(0, 10);
}

/** Must produce the same key as `dedupeKeyFor` does for a normalised expense row. */
export function expenseDedupeKey(vendor: string | null, amountMinor: string | number, spentAt: string | Date | null): string {
  return [vendor ?? "", String(Number(amountMinor)), isoDay(spentAt)].join("|").toLowerCase();
}

const expenses: ImportTarget = {
  key: "expenses",
  label: "Expenses",
  description: "Money spent, for the accounting ledger.",
  table: "expenses",
  area: "billing",
  dedupeKey: ["vendor", "amount_minor", "spent_at"],
  fields: [
    { key: "spent_at", label: "Date", type: "date", required: true, synonyms: ["date", "spent at", "spent", "transaction date", "paid on", "when", "posted"] },
    { key: "amount_minor", label: "Amount", type: "money", required: true, synonyms: ["amount", "total", "cost", "price", "value", "debit", "spend"] },
    { key: "currency", label: "Currency", type: "string", synonyms: ["currency", "ccy", "currency code"] },
    { key: "vendor", label: "Vendor", type: "string", synonyms: ["vendor", "payee", "merchant", "supplier", "paid to", "store", "name"] },
    { key: "category", label: "Category", type: "string", synonyms: ["category", "type", "account", "class", "bucket"] },
    { key: "description", label: "Description", type: "string", synonyms: ["description", "memo", "notes", "details", "narrative", "reference"] },
  ],
  async existingKeys(dataId) {
    // spent_at is TIMESTAMPTZ: pg hands it back as a Date, whose String() form
    // is "Mon Jan 15 2024 …", so it must be normalised to YYYY-MM-DD to match
    // the ISO date the coercer produces for incoming rows.
    const rows = await query<{ vendor: string | null; amount_minor: string | number; spent_at: string | Date | null }>(
      `SELECT vendor, amount_minor, spent_at FROM expenses WHERE user_id = $1`,
      [dataId]
    );
    return new Set(rows.map((r) => expenseDedupeKey(r.vendor, r.amount_minor, r.spent_at)));
  },
  async insert(dataId, rows) {
    const fallback = await getWorkspaceCurrency(dataId);
    await insertRows(
      "expenses",
      ["id", "user_id", "category", "vendor", "description", "amount_minor", "currency", "spent_at"],
      rows.map((r) => [
        randomUUID(),
        dataId,
        // expenses.category is NOT NULL DEFAULT 'general'; an explicit NULL would fail the insert.
        s(r.category) ?? "general",
        s(r.vendor),
        s(r.description),
        n(r.amount_minor) ?? 0,
        (s(r.currency) ?? fallback).toUpperCase().slice(0, 3),
        s(r.spent_at),
      ])
    );
  },
};

export const IMPORT_TARGETS: Record<ImportTargetKey, ImportTarget> = {
  crm_contacts: contacts,
  leads,
  tasks,
  products,
  expenses,
};

export function getImportTarget(key: ImportTargetKey): ImportTarget {
  return IMPORT_TARGETS[key];
}

/** Serialisable description for the UI (no functions). */
export function describeTargets(): Array<{ key: ImportTargetKey; label: string; description: string; fields: ImportField[]; dedupeKey: string[]; requireOneOf?: { fields: string[]; label: string } }> {
  return IMPORT_TARGET_KEYS.map((k) => {
    const t = IMPORT_TARGETS[k];
    return { key: t.key, label: t.label, description: t.description, fields: t.fields, dedupeKey: t.dedupeKey, requireOneOf: t.requireOneOf };
  });
}
