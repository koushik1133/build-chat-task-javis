import { randomUUID } from "crypto";
import { z } from "zod";
import { query, queryOne } from "@/lib/dsql";
import { recordAudit } from "@/lib/audit";
import { deleteAttachment, openAttachment, uploadAttachment } from "@/lib/attachments/store";
import { RecruitingError } from "@/lib/recruiting/errors";
import { isAdmin, staffIdForUser, type Viewer } from "./access";
import { EMPLOYEE_DOC_KINDS, type EmployeeDocDTO, type EmployeeDocKind } from "./types";
import { CalendarDate } from "@/lib/validation/calendar-date";

/**
 * Employee documents (contracts, IDs, tax forms…). Restricted: owners/admins
 * manage them; the employee sees only the ones flagged `employee_visible`.
 * Bytes go through the attachments lib under entity kind "employee", which the
 * generic attachment routes gate on the owner/admin-only "settings" area.
 */

interface Row {
  id: string;
  staff_id: string;
  kind: string;
  title: string;
  attachment_id: string;
  file_name: string | null;
  size_bytes: string | number | null;
  employee_visible: boolean;
  expires_on: string | null;
  created_at: string | Date;
}

const COLS = `d.id, d.staff_id, d.kind, d.title, d.attachment_id, a.file_name, a.size_bytes, d.employee_visible, d.expires_on::text AS expires_on, d.created_at`;
const FROM = `employee_documents d LEFT JOIN attachments a ON a.id = d.attachment_id AND a.user_id = d.user_id AND a.deleted_at IS NULL`;

function toDto(r: Row): EmployeeDocDTO {
  return {
    id: r.id,
    staff_id: r.staff_id,
    kind: (EMPLOYEE_DOC_KINDS as readonly string[]).includes(r.kind) ? (r.kind as EmployeeDocKind) : "other",
    title: r.title,
    attachment_id: r.attachment_id,
    file_name: r.file_name,
    size_bytes: r.size_bytes === null ? null : Number(r.size_bytes),
    employee_visible: Boolean(r.employee_visible),
    expires_on: r.expires_on?.slice(0, 10) ?? null,
    created_at: new Date(r.created_at).toISOString(),
  };
}

export const EmployeeDocMetaSchema = z
  .object({
    staff_id: z.string().trim().min(1).max(100),
    kind: z.enum(EMPLOYEE_DOC_KINDS).default("other"),
    title: z.string().trim().min(1).max(160),
    employee_visible: z.boolean().default(false),
    expires_on: CalendarDate.nullable().optional(),
  })
  .strict();
export type EmployeeDocMeta = z.infer<typeof EmployeeDocMetaSchema>;

/** Admins: every document for the staff member. Employee: only their own, employee-visible ones. Others: nothing (404 upstream). */
export async function listEmployeeDocs(dataId: string, staffId: string, viewer: Viewer): Promise<EmployeeDocDTO[]> {
  if (!isAdmin(viewer)) {
    const mine = await staffIdForUser(dataId, viewer.userId);
    if (mine !== staffId) throw new RecruitingError(404, "Staff profile not found");
    const rows = await query<Row>(`SELECT ${COLS} FROM ${FROM} WHERE d.user_id = $1 AND d.staff_id = $2 AND d.employee_visible = TRUE ORDER BY d.created_at DESC LIMIT 200`, [dataId, staffId]);
    return rows.map(toDto);
  }
  const rows = await query<Row>(`SELECT ${COLS} FROM ${FROM} WHERE d.user_id = $1 AND d.staff_id = $2 ORDER BY d.created_at DESC LIMIT 200`, [dataId, staffId]);
  return rows.map(toDto);
}

export async function uploadEmployeeDoc(dataId: string, meta: EmployeeDocMeta, file: { name: string; type: string | null; bytes: Buffer }, viewer: Viewer): Promise<EmployeeDocDTO> {
  if (!isAdmin(viewer)) throw new RecruitingError(403, "Only owners and admins can add employee documents");
  const staff = await queryOne<{ id: string }>(`SELECT id FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, meta.staff_id]);
  if (!staff) throw new RecruitingError(404, "Staff profile not found");
  const att = await uploadAttachment(dataId, { entityKind: "employee", entityId: meta.staff_id, fileName: file.name, declaredType: file.type, bytes: file.bytes, visibility: "internal", uploadedBy: viewer.userId });
  const id = randomUUID();
  await query(
    `INSERT INTO employee_documents (id, user_id, staff_id, kind, title, attachment_id, employee_visible, expires_on, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, dataId, meta.staff_id, meta.kind, meta.title, att.id, meta.employee_visible, meta.expires_on ?? null, viewer.userId]
  ).catch(async (err: unknown) => {
    // Without its document entry nobody could see the file or delete it.
    await deleteAttachment(dataId, att.id, viewer.userId).catch(() => undefined);
    throw err;
  });
  void recordAudit({ dataId, userId: viewer.userId }, { action: "employee_document.added", entity: "staff_profile", entityId: meta.staff_id, after: { document_id: id, kind: meta.kind } });
  const row = await queryOne<Row>(`SELECT ${COLS} FROM ${FROM} WHERE d.user_id = $1 AND d.id = $2`, [dataId, id]);
  return toDto(row as Row);
}

/** Bytes for a document the viewer may read (admins, or the employee for visible docs). Every download is audited. */
export async function openEmployeeDoc(dataId: string, id: string, viewer: Viewer): Promise<{ doc: EmployeeDocDTO; opened: NonNullable<Awaited<ReturnType<typeof openAttachment>>> }> {
  const row = await queryOne<Row>(`SELECT ${COLS} FROM ${FROM} WHERE d.user_id = $1 AND d.id = $2`, [dataId, id]);
  if (!row) throw new RecruitingError(404, "Document not found");
  if (!isAdmin(viewer)) {
    const mine = await staffIdForUser(dataId, viewer.userId);
    if (mine !== row.staff_id || !row.employee_visible) throw new RecruitingError(404, "Document not found");
  }
  const opened = await openAttachment(dataId, row.attachment_id);
  if (!opened) throw new RecruitingError(404, "File not found");
  void recordAudit({ dataId, userId: viewer.userId }, { action: "employee_document.downloaded", entity: "staff_profile", entityId: row.staff_id, after: { document_id: id } });
  return { doc: toDto(row), opened };
}

export async function deleteEmployeeDoc(dataId: string, id: string, viewer: Viewer): Promise<boolean> {
  if (!isAdmin(viewer)) throw new RecruitingError(403, "Only owners and admins can remove employee documents");
  const row = await queryOne<{ attachment_id: string; staff_id: string }>(`SELECT attachment_id, staff_id FROM employee_documents WHERE user_id = $1 AND id = $2`, [dataId, id]);
  if (!row) return false;
  await deleteAttachment(dataId, row.attachment_id, viewer.userId).catch(() => undefined);
  await query(`DELETE FROM employee_documents WHERE user_id = $1 AND id = $2`, [dataId, id]);
  void recordAudit({ dataId, userId: viewer.userId }, { action: "employee_document.deleted", entity: "staff_profile", entityId: row.staff_id, after: { document_id: id } });
  return true;
}
