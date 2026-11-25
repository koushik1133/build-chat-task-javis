import type { CrewToken } from "@/lib/crew";
import { SpendError } from "./errors";
import { getPolicy } from "./people";
import { assertReceiptMeta, storeReceipt, suggestFromReceipt } from "./receipts";
import { addItem, deleteItem, getClaim, getClaimDetail, listClaims, openDraftFor, submitClaim, type ClaimOwner } from "./store";
import type { ClaimDTO, ClaimDetail, ItemInput, ReceiptSuggestion } from "./types";

/**
 * Crew mode (/m/[token]): field staff file receipts from their phone. Only
 * crew links tied to a staff profile can file claims, and only on that
 * person's own claims — the token is the whole identity.
 */

export interface CrewSpend {
  enabled: boolean;
  currency: string;
  categories: Array<{ key: string; label: string }>;
  mileage_unit: string;
  vehicles: string[];
  draft: ClaimDetail | null;
  recent: ClaimDTO[];
}

/** Crew sees its own claim without internal approver identities. */
function crewView(d: ClaimDetail | null): ClaimDetail {
  if (!d) throw new SpendError(404, "Claim not found.");
  return { ...d, approver_user_ids: [], approvals: d.approvals.map((a) => ({ ...a, approver_user_id: null })), can_edit: d.status === "draft", can_decide: false };
}

function owner(t: CrewToken): ClaimOwner {
  if (!t.staff_id) throw new SpendError(403, "This link is not tied to a staff profile, so it cannot file expenses.");
  return { staffId: t.staff_id, claimantUserId: null, source: "crew", actorId: `crew:${t.id}` };
}

async function ownClaim(t: CrewToken, claimId: string): Promise<ClaimDTO> {
  const c = await getClaim(t.user_id, claimId);
  if (!c || !t.staff_id || c.staff_id !== t.staff_id) throw new SpendError(404, "Claim not found.");
  return c;
}

export async function crewSpend(t: CrewToken): Promise<CrewSpend> {
  const policy = (await getPolicy(t.user_id)).config;
  const base = {
    currency: policy.currency,
    categories: policy.categories.filter((c) => c.key !== "mileage" && c.key !== "per_diem").map((c) => ({ key: c.key, label: c.label })),
    mileage_unit: policy.mileage.unit,
    vehicles: Object.keys(policy.mileage.rates),
  };
  if (!t.staff_id) return { enabled: false, ...base, draft: null, recent: [] };
  const recent = await listClaims(t.user_id, { staffId: t.staff_id, limit: 10 });
  const draftRow = recent.find((c) => c.status === "draft") ?? null;
  const draft = draftRow ? crewView(await getClaimDetail(t.user_id, draftRow.id, null)) : null;
  return { enabled: true, ...base, draft, recent };
}

export async function crewUploadReceipt(t: CrewToken, file: { name: string; type: string | null; bytes: Buffer }): Promise<{ claim_id: string; attachment_id: string; suggestion: ReceiptSuggestion }> {
  assertReceiptMeta(file.name, file.type, file.bytes.length);
  const draft = await openDraftFor(t.user_id, owner(t));
  const att = await storeReceipt(t.user_id, draft.id, file, `crew:${t.id}`);
  const suggestion = await suggestFromReceipt(t.user_id, file.bytes, att.content_type);
  return { claim_id: draft.id, attachment_id: att.id, suggestion };
}

export async function crewAddItem(t: CrewToken, input: ItemInput): Promise<ClaimDetail> {
  const draft = await openDraftFor(t.user_id, owner(t));
  // Crew may tag a project (job) as billable; customer links are left to the office.
  await addItem(t.user_id, draft.id, { ...input, contact_id: null, billable: Boolean(input.billable && input.project_id) });
  return crewView(await getClaimDetail(t.user_id, draft.id, null));
}

export async function crewDeleteItem(t: CrewToken, claimId: string, itemId: string): Promise<ClaimDetail> {
  const c = await ownClaim(t, claimId);
  if (c.status !== "draft") throw new SpendError(409, "Only draft claims can be changed.");
  if (!(await deleteItem(t.user_id, claimId, itemId))) throw new SpendError(404, "Item not found.");
  return crewView(await getClaimDetail(t.user_id, claimId, null));
}

export async function crewSubmit(t: CrewToken, claimId: string): Promise<ClaimDTO> {
  await ownClaim(t, claimId);
  return submitClaim(t.user_id, claimId, `crew:${t.id}`);
}
