import { query } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import { CONTRACT_COLS, toContractDto, type ContractRow } from "./store";
import { CONTRACT_TYPE_LABELS } from "./types";

/** What a customer sees in the portal: in-force or finished contracts they are party to — never drafts, values of other parties or internal notes. */
export interface PortalContract {
  id: string;
  number: string;
  title: string;
  type: string;
  status: "signed" | "active" | "renewed" | "expired" | "terminated";
  start_date: string | null;
  end_date: string | null;
  auto_renew: boolean;
  notice_deadline: string | null;
  signed_at: string | null;
  signed_pdf_hash: string | null;
  /** Portal-visible attachment id of the signed PDF (download via /api/p/portal/[token]/attachments?id=). */
  signed_file_id: string | null;
}

const PORTAL_STATUSES = ["signed", "active", "renewed", "expired", "terminated"] as const;

export async function portalContracts(dataId: string, contactId: string): Promise<PortalContract[]> {
  if (!(await tableExists("contracts"))) return [];
  const rows = await query<ContractRow>(
    `SELECT ${CONTRACT_COLS} FROM contracts WHERE user_id = $1 AND counterparty_kind = ANY($2::text[]) AND counterparty_id = $3 AND status = ANY($4::text[]) ORDER BY created_at DESC LIMIT 100`,
    [dataId, ["customer", "partner"], contactId, [...PORTAL_STATUSES]]
  );
  const contracts = rows.map(toContractDto);
  const docIds = contracts.map((c) => c.document_id).filter((d): d is string => Boolean(d));
  const files = new Map<string, string>();
  const hashes = new Map<string, string | null>();
  if (docIds.length) {
    const docs = await query<{ id: string; signed_pdf_hash: string | null }>(`SELECT id, signed_pdf_hash FROM documents WHERE user_id = $1 AND id = ANY($2::text[]) AND status = 'signed'`, [dataId, docIds]).catch(() => []);
    for (const d of docs) hashes.set(d.id, d.signed_pdf_hash);
    if (await tableExists("attachments")) {
      const att = await query<{ id: string; entity_id: string }>(
        `SELECT id, entity_id FROM attachments WHERE user_id = $1 AND entity_kind = 'document' AND entity_id = ANY($2::text[]) AND visibility = 'portal' AND deleted_at IS NULL ORDER BY created_at DESC`,
        [dataId, docIds]
      ).catch(() => []);
      for (const a of att) if (!files.has(a.entity_id)) files.set(a.entity_id, a.id);
    }
  }
  return contracts.map((c) => ({
    id: c.id,
    number: c.number,
    title: c.title,
    type: CONTRACT_TYPE_LABELS[c.contract_type],
    status: c.status as PortalContract["status"],
    start_date: c.start_date,
    end_date: c.end_date,
    auto_renew: c.auto_renew,
    notice_deadline: c.notice_deadline,
    signed_at: c.signed_at,
    signed_pdf_hash: c.document_id ? hashes.get(c.document_id) ?? null : null,
    signed_file_id: c.document_id ? files.get(c.document_id) ?? null : null,
  }));
}
