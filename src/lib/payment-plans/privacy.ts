import { query } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";

/** Data-subject export and erasure for reviews, deposits, payment plans and saved cards. Money records stay; the person goes. */

export async function exportReputationSubject(dataId: string, contactId: string | null): Promise<Record<string, unknown>> {
  if (!contactId || !(await tableExists("deposits"))) return {};
  const [deposits, plans, cards, charges, requests, feedback, reviews] = await Promise.all([
    query(`SELECT label, amount_minor, currency, status, refundable, paid_at, created_at FROM deposits WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT 500`, [dataId, contactId]),
    query(`SELECT invoice_id, status, total_minor, currency, instalment_count, consent_text, consent_at, consent_ip, created_at FROM payment_plans WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT 200`, [dataId, contactId]),
    query(`SELECT purpose, status, label, currency, max_charge_minor, charged_minor, consent_text, consent_at, consent_ip, removed_at, created_at FROM saved_payment_methods WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT 200`, [dataId, contactId]),
    query(`SELECT kind, amount_minor, currency, reason, status, created_at FROM card_charges WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT 500`, [dataId, contactId]),
    query(`SELECT entity_kind, channel, status, sent_at, opened_at, clicked_at, feedback_at FROM review_requests WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT 500`, [dataId, contactId]),
    query(`SELECT message, created_at FROM review_feedback WHERE user_id = $1 AND contact_id = $2 ORDER BY created_at DESC LIMIT 200`, [dataId, contactId]),
    query(`SELECT source_kind, author_name, rating, body, reviewed_at, reply_text FROM reputation_reviews WHERE user_id = $1 AND contact_id = $2 ORDER BY reviewed_at DESC LIMIT 200`, [dataId, contactId]),
  ]);
  return { deposits, payment_plans: plans, saved_cards: cards, card_charges: charges, review_requests: requests, review_feedback: feedback, reviews };
}

export async function eraseReputationSubject(dataId: string, contactId: string | null): Promise<Record<string, number>> {
  if (!contactId || !(await tableExists("deposits"))) return {};
  const n = async (sql: string): Promise<number> => (await query(`${sql} RETURNING id`, [dataId, contactId])).length;
  return {
    // Saved cards go first: nothing can be charged after an erasure.
    saved_payment_methods: await n(`UPDATE saved_payment_methods SET status = 'removed', payment_ref = NULL, consent_ip = NULL, consent_ua = NULL, removed_at = COALESCE(removed_at, NOW()), removed_by = COALESCE(removed_by, 'erasure'), updated_at = NOW() WHERE user_id = $1 AND contact_id = $2`),
    ...((await tableExists("payment_setups")) ? { payment_setups: await n(`DELETE FROM payment_setups WHERE user_id = $1 AND contact_id = $2`) } : {}),
    payment_plans: await n(`UPDATE payment_plans SET method_id = NULL, autopay = FALSE, consent_ip = NULL, consent_ua = NULL, updated_at = NOW() WHERE user_id = $1 AND contact_id = $2`),
    review_feedback: await n(`DELETE FROM review_feedback WHERE user_id = $1 AND contact_id = $2`),
    review_requests: await n(`UPDATE review_requests SET contact_id = NULL, status = CASE WHEN status = 'queued' THEN 'skipped' ELSE status END WHERE user_id = $1 AND contact_id = $2`),
    review_request_caps: await n(`DELETE FROM review_request_caps WHERE user_id = $1 AND contact_id = $2`),
    reputation_reviews: await n(`UPDATE reputation_reviews SET author_name = 'A customer', body = NULL, contact_id = NULL, show_on_wall = FALSE, updated_at = NOW() WHERE user_id = $1 AND contact_id = $2`),
  };
}
