import { query } from "@/lib/dsql";
import { runBatchedStatement } from "@/lib/db/batch";
import { tableExists } from "@/lib/table-exists";
import { removeObject } from "@/lib/attachments/storage";

/** Data subject requests: what sales holds about one person, and how it is removed. */

export async function exportSalesSubject(dataId: string, contactId: string | null, email: string | null): Promise<Record<string, unknown>> {
  if (!(await tableExists("form_submissions"))) return {};
  const [submissions, deals, scores] = await Promise.all([
    query(`SELECT s.id, f.name AS form, s.answers, s.utm, s.created_at FROM form_submissions s LEFT JOIN forms f ON f.id = s.form_id AND f.user_id = s.user_id WHERE s.user_id = $1 AND (($2::text IS NOT NULL AND s.contact_id = $2) OR ($3::text IS NOT NULL AND lower(s.email) = $3)) ORDER BY s.created_at DESC LIMIT 500`, [dataId, contactId, email]),
    contactId ? query(`SELECT id, title, status, value_minor, currency, expected_close::text AS expected_close, created_at, closed_at FROM sales_deals WHERE user_id = $1 AND contact_id = $2 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 500`, [dataId, contactId]) : Promise.resolve([]),
    contactId ? query(`SELECT score, fit_score, activity_score, band, breakdown, qualified_at, computed_at FROM lead_scores WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]) : Promise.resolve([]),
  ]);
  return { form_submissions: submissions, deals, lead_scores: scores };
}

/** Deals keep their value for the sales records; names, answers, notes and scores go. Files are removed with the subject's attachments. */
export async function eraseSalesSubject(dataId: string, contactId: string | null, email: string | null, phone: string | null): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (!(await tableExists("form_submissions"))) return out;
  const run = async (key: string, sql: string, params: unknown[]) => {
    out[key] = (await runBatchedStatement(sql, params)) ?? (await query(`${sql} RETURNING user_id`, params)).length;
  };
  const where = `user_id = $1 AND (($2::text IS NOT NULL AND contact_id = $2) OR ($3::text IS NOT NULL AND lower(email) = $3))`;
  // Files sent with a submission that only matches by address are not among the contact's own attachments.
  const files = await query<{ id: string; storage_path: string }>(`SELECT id, storage_path FROM attachments WHERE user_id = $1 AND entity_kind = 'form_submission' AND entity_id IN (SELECT id FROM form_submissions WHERE ${where}) LIMIT 2000`, [dataId, contactId, email]);
  for (const f of files) await removeObject(f.storage_path).catch(() => undefined);
  if (files.length) await query(`DELETE FROM attachments WHERE user_id = $1 AND id = ANY($2)`, [dataId, files.map((f) => f.id)]);
  await run("form_submissions", `DELETE FROM form_submissions WHERE ${where}`, [dataId, contactId, email]);
  if (contactId) {
    await query(`DELETE FROM form_contact_keys WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]);
    await run("lead_scores", `DELETE FROM lead_scores WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]);
    await run("sales_deal_activities", `DELETE FROM sales_deal_activities WHERE user_id = $1 AND deal_id IN (SELECT id FROM sales_deals WHERE user_id = $1 AND contact_id = $2)`, [dataId, contactId]);
    await query(`UPDATE sales_deal_history SET note = NULL WHERE user_id = $1 AND deal_id IN (SELECT id FROM sales_deals WHERE user_id = $1 AND contact_id = $2) AND note IS NOT NULL`, [dataId, contactId]);
    await run("sales_deals", `UPDATE sales_deals SET title = 'Erased', contact_id = NULL, next_step = NULL, updated_at = NOW() WHERE user_id = $1 AND contact_id = $2`, [dataId, contactId]);
  }
  if (phone) {
    const digits = phone.replace(/\D/g, "");
    await run("missed_calls", `DELETE FROM missed_calls WHERE user_id = $1 AND regexp_replace(from_number, '[^0-9]', '', 'g') = $2`, [dataId, digits]);
    await query(`DELETE FROM missed_call_windows WHERE user_id = $1 AND regexp_replace(phone, '[^0-9]', '', 'g') = $2`, [dataId, digits]);
  }
  return out;
}
