import { randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { TicketInputError } from "./tickets";

/** Answers the support team keeps and reuses. One shared list per workspace, keyed by the org data id. */

const TABLE = "ticket_saved_replies";
const COLS = "id, title, body, created_at, updated_at";
/** Every reply is sent to the screen at once, so the list stays bounded. */
export const SAVED_REPLY_LIMIT = 200;

export interface SavedReply {
  id: string;
  title: string;
  body: string;
  created_at: string;
  updated_at: string;
}

export interface SavedReplyInput {
  title: string;
  body: string;
}

export async function listSavedReplies(dataId: string): Promise<SavedReply[]> {
  if (!(await tableExists(TABLE))) return [];
  return query<SavedReply>(`SELECT ${COLS} FROM ticket_saved_replies WHERE user_id = $1 ORDER BY LOWER(title) ASC, id ASC LIMIT ${SAVED_REPLY_LIMIT}`, [dataId]);
}

export async function createSavedReply(dataId: string, input: SavedReplyInput, actorId: string | null): Promise<SavedReply> {
  if (!(await tableExists(TABLE))) throw new TicketInputError("Saved replies are not ready yet. Try again after the next update.");
  const count = await queryOne<{ n: string | number }>(`SELECT COUNT(*) AS n FROM ticket_saved_replies WHERE user_id = $1`, [dataId]);
  if (Number(count?.n ?? 0) >= SAVED_REPLY_LIMIT) throw new TicketInputError(`You can keep up to ${SAVED_REPLY_LIMIT} saved replies. Delete one you no longer use first.`);
  const row = await queryOne<SavedReply>(
    `INSERT INTO ticket_saved_replies (id, user_id, title, body, created_by, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, NOW(), NOW()) RETURNING ${COLS}`,
    [randomUUID(), dataId, input.title, input.body, actorId]
  );
  if (!row) throw new Error("saved reply missing after insert");
  return row;
}

/** Null when this workspace has no such reply. */
export async function updateSavedReply(dataId: string, id: string, patch: Partial<SavedReplyInput>): Promise<SavedReply | null> {
  if (!(await tableExists(TABLE))) return null;
  return queryOne<SavedReply>(
    `UPDATE ticket_saved_replies SET title = COALESCE($3, title), body = COALESCE($4, body), updated_at = NOW() WHERE user_id = $1 AND id = $2 RETURNING ${COLS}`,
    [dataId, id, patch.title ?? null, patch.body ?? null]
  );
}

export async function deleteSavedReply(dataId: string, id: string): Promise<boolean> {
  if (!(await tableExists(TABLE))) return false;
  return (await query<{ id: string }>(`DELETE FROM ticket_saved_replies WHERE user_id = $1 AND id = $2 RETURNING id`, [dataId, id])).length > 0;
}
