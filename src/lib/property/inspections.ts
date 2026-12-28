import { randomUUID } from "crypto";
import type { z } from "zod";
import { query, queryOne, withRetry } from "@/lib/dsql";
import { notFound, PropertyError } from "./errors";
import type { InspectionInput, InspectionItemT, InspectionPatch, Signature } from "./pure";
import { iso, isoOrNull, parseJson, requireUnit, type Ts } from "./store";

/** Move-in, move-out and routine inspections: room by room condition, photos (attachments) and two signatures. */

export interface SignatureDTO { name: string; at: string; ip: string | null }
export interface InspectionDTO {
  id: string;
  unit_id: string;
  unit_name: string;
  property_name: string;
  lease_id: string | null;
  kind: string;
  status: "draft" | "completed" | "signed";
  scheduled_on: string | null;
  items: InspectionItemT[];
  notes: string | null;
  staff_signature: SignatureDTO | null;
  tenant_signature: SignatureDTO | null;
  completed_at: string | null;
  created_at: string;
}
interface Row { id: string; unit_id: string; unit_name: string; property_name: string; lease_id: string | null; kind: string; status: string; scheduled_on: string | null; items: string | null; notes: string | null; staff_signature: string | null; tenant_signature: string | null; completed_at: Ts | null; created_at: Ts }
const SELECT = `SELECT n.id, n.unit_id, u.name AS unit_name, p.name AS property_name, n.lease_id, n.kind, n.status, n.scheduled_on::text AS scheduled_on, n.items, n.notes, n.staff_signature, n.tenant_signature, n.completed_at, n.created_at
  FROM prop_inspections n JOIN prop_units u ON u.id = n.unit_id AND u.user_id = n.user_id JOIN prop_properties p ON p.id = u.property_id AND p.user_id = u.user_id`;
const DEFAULT_AREAS = ["Entrance", "Living room", "Kitchen", "Bathroom", "Bedroom", "Windows and doors", "Heating and water", "Meters and keys"];

function toDTO(r: Row): InspectionDTO {
  const sig = (raw: string | null): SignatureDTO | null => (raw ? (parseJson<SignatureDTO | Record<string, never>>(raw, {}) as SignatureDTO) : null);
  return { ...r, status: r.status === "signed" ? "signed" : r.status === "completed" ? "completed" : "draft", items: parseJson<InspectionItemT[]>(r.items, []), staff_signature: sig(r.staff_signature), tenant_signature: sig(r.tenant_signature), completed_at: isoOrNull(r.completed_at), created_at: iso(r.created_at) };
}
export async function listInspections(dataId: string, o: { unitId?: string | null; leaseId?: string | null; contactId?: string | null } = {}): Promise<InspectionDTO[]> {
  const params: unknown[] = [dataId];
  let sql = `${SELECT} WHERE n.user_id = $1`;
  if (o.unitId) { params.push(o.unitId); sql += ` AND n.unit_id = $${params.length}`; }
  if (o.leaseId) { params.push(o.leaseId); sql += ` AND n.lease_id = $${params.length}`; }
  if (o.contactId) { params.push(o.contactId); sql += ` AND n.status <> 'draft' AND n.lease_id IN (SELECT id FROM prop_leases WHERE user_id = $1 AND contact_id = $${params.length})`; }
  return (await query<Row>(`${sql} ORDER BY n.created_at DESC, n.id DESC LIMIT 200`, params)).map(toDTO);
}
export async function getInspection(dataId: string, id: string): Promise<InspectionDTO | null> {
  const r = await queryOne<Row>(`${SELECT} WHERE n.user_id = $1 AND n.id = $2`, [dataId, id]);
  return r ? toDTO(r) : null;
}
async function need(dataId: string, id: string): Promise<InspectionDTO> {
  const n = await getInspection(dataId, id);
  if (!n) throw notFound("Inspection");
  return n;
}

export async function createInspection(dataId: string, input: z.infer<typeof InspectionInput>, actor: string): Promise<InspectionDTO> {
  const unit = await requireUnit(dataId, input.unit_id);
  let leaseId: string | null = null;
  if (input.lease_id) {
    const l = await queryOne<{ id: string }>(`SELECT id FROM prop_leases WHERE user_id = $1 AND id = $2 AND unit_id = $3`, [dataId, input.lease_id, unit.id]);
    if (!l) throw notFound("Lease");
    leaseId = l.id;
  }
  if (input.kind !== "routine" && !leaseId) throw new PropertyError("lease_required", "Choose the lease for a move-in or move-out inspection");
  // A move-out starts from the move-in record, so both can be compared line by line.
  const before = input.kind === "move_out" && leaseId ? await queryOne<{ items: string | null }>(`SELECT items FROM prop_inspections WHERE user_id = $1 AND lease_id = $2 AND kind = 'move_in' AND status <> 'draft' ORDER BY created_at DESC LIMIT 1`, [dataId, leaseId]) : null;
  const areas = input.areas?.length ? input.areas : before ? parseJson<InspectionItemT[]>(before.items, []).map((i) => i.area) : DEFAULT_AREAS;
  const items: InspectionItemT[] = areas.map((area) => ({ area, condition: null, note: null, photo_ids: [] }));
  const id = randomUUID();
  await query(`INSERT INTO prop_inspections (id, user_id, unit_id, lease_id, kind, scheduled_on, items, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [id, dataId, unit.id, leaseId, input.kind, input.scheduled_on ?? null, JSON.stringify(items), actor]);
  return need(dataId, id);
}

/** Edits stop once the inspection is completed: the tenant signs what they were shown. */
export async function updateInspection(dataId: string, id: string, patch: z.infer<typeof InspectionPatch>): Promise<InspectionDTO> {
  const n = await need(dataId, id);
  const items = patch.items ?? n.items;
  const photos = items.flatMap((i) => i.photo_ids ?? []);
  if (patch.items && photos.length > 0) {
    const own = await query<{ id: string }>(`SELECT id FROM attachments WHERE user_id = $1 AND entity_kind = 'property_inspection' AND entity_id = $2 AND id = ANY($3::text[]) AND deleted_at IS NULL`, [dataId, id, photos]);
    if (own.length !== new Set(photos).size) throw notFound("Photo");
  }
  const sig = patch.staff_signature ? JSON.stringify({ name: patch.staff_signature.name, at: new Date().toISOString(), ip: null }) : null;
  if (patch.complete) {
    if (items.some((i) => !i.condition)) throw new PropertyError("incomplete", "Set the condition of every area first", 409);
    if (!sig && !n.staff_signature) throw new PropertyError("signature_required", "Sign before completing", 409);
  }
  const rows = await withRetry(() =>
    query(
      `UPDATE prop_inspections SET items = $3, notes = COALESCE($4, notes), scheduled_on = COALESCE($5::date, scheduled_on), staff_signature = COALESCE($6, staff_signature), status = CASE WHEN $7 THEN 'completed' ELSE status END, completed_at = CASE WHEN $7 THEN NOW() ELSE completed_at END, updated_at = NOW()
        WHERE id = $1 AND user_id = $2 AND status = 'draft' RETURNING id`,
      [id, dataId, JSON.stringify(items), patch.notes ?? null, patch.scheduled_on ?? null, sig, patch.complete === true]
    )
  );
  if (rows.length === 0) throw new PropertyError("conflict", "This inspection is complete and cannot change", 409);
  return need(dataId, id);
}

/** Tenant signature, from the portal (own lease only) or on the inspector's device. Once. */
export async function signInspection(dataId: string, id: string, input: z.infer<typeof Signature>, o: { contactId?: string | null; ip: string | null }): Promise<InspectionDTO> {
  const n = await need(dataId, id);
  if (o.contactId) {
    const own = n.lease_id ? await queryOne(`SELECT id FROM prop_leases WHERE user_id = $1 AND id = $2 AND contact_id = $3`, [dataId, n.lease_id, o.contactId]) : null;
    if (!own) throw notFound("Inspection");
  }
  const rows = await withRetry(() => query(`UPDATE prop_inspections SET tenant_signature = $3, status = 'signed', updated_at = NOW() WHERE id = $1 AND user_id = $2 AND status = 'completed' AND tenant_signature IS NULL RETURNING id`, [id, dataId, JSON.stringify({ name: input.name, at: new Date().toISOString(), ip: o.ip })]));
  if (rows.length === 0) throw new PropertyError("conflict", n.tenant_signature ? "Already signed" : "The inspection is not complete yet", 409);
  return need(dataId, id);
}
