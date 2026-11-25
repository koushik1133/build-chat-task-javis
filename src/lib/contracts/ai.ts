import { inflateRawSync } from "zlib";
import { query } from "@/lib/dsql";
import { UNTRUSTED_PREAMBLE, wrapUntrusted } from "@/lib/ai/untrusted";
import { meteredComplete } from "@/lib/llm/metering";
import { parseModelJson } from "@/lib/model-json";
import { getAttachment } from "@/lib/attachments/store";
import { AREA_FOR_ENTITY, VIEW_NEEDS_EDIT } from "@/lib/attachments/types";
import type { Area } from "@/lib/auth/roles";
import { getObject } from "@/lib/attachments/storage";
import { getDocument } from "@/lib/documents/documents";
import { listClauses } from "./clauses";
import { ContractError, missingLibraryClauses, riskNotes, validateExtraction, validateRiskFlags, type ExtractedTerms, type RiskFlag } from "./pure";
import { requireContract } from "./store";
import { CONTRACT_TYPES, OBLIGATION_KINDS } from "./types";

/**
 * AI assists for contracts. Both features treat contract text as untrusted
 * (third-party paper can carry prompt injection): it is wrapped with a nonce
 * marker, the model gets the untrusted-content rules, output is parsed as JSON
 * and validated with zod. Nothing is written automatically — extraction
 * returns suggestions for a human to confirm, and risk flags only become
 * draft notes when the operator asks to save them.
 */

const MAX_TEXT = 60_000;

/* ─── text from an uploaded file ───────────────────────────────────────── */

/** Minimal ZIP reader for DOCX: finds `word/document.xml` through the central directory and inflates it. */
export function docxToText(buf: Buffer): string {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ContractError("Not a valid DOCX file", 415, "unsupported_file");
  const entries = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (name === "word/document.xml") {
      const lNameLen = buf.readUInt16LE(localOffset + 26);
      const lExtraLen = buf.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + lNameLen + lExtraLen;
      const raw = buf.subarray(start, start + compSize);
      const xml = (method === 0 ? raw : inflateRawSync(raw)).toString("utf8");
      return xml
        .replace(/<w:tab\/>/g, "\t")
        .replace(/<\/w:p>/g, "\n")
        .replace(/<w:br\/>/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, "&")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new ContractError("DOCX has no document body", 415, "unsupported_file");
}

/** `canView` decides by the attachment's own area: HR files, CVs and receipts must not be readable through contract extraction. */
export async function attachmentText(dataId: string, attachmentId: string, canView?: (area: Area) => boolean): Promise<string> {
  const a = await getAttachment(dataId, attachmentId);
  if (!a || VIEW_NEEDS_EDIT.has(a.entity_kind) || (canView && !canView(AREA_FOR_ENTITY[a.entity_kind]))) throw new ContractError("Attachment not found", 404, "not_found");
  const obj = await getObject(a.storage_path, a.content_type);
  if (!obj) throw new ContractError("Attachment bytes are not available", 404, "not_found");
  const name = a.file_name.toLowerCase();
  if (a.content_type === "application/pdf" || name.endsWith(".pdf")) {
    const { pdfText, PdfTextError } = await import("@/lib/pdf-text");
    try {
      return await pdfText(obj.bytes);
    } catch (err) {
      if (err instanceof PdfTextError && err.code !== "parse_failed") throw new ContractError("This PDF is too large or too complex to read. Paste the contract text instead.", 422, "unreadable_file");
      throw err;
    }
  }
  if (name.endsWith(".docx") || a.content_type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") return docxToText(obj.bytes);
  if (a.content_type.startsWith("text/") || name.endsWith(".txt") || name.endsWith(".md")) return obj.bytes.toString("utf8");
  throw new ContractError("Upload a PDF, DOCX or text file, or paste the contract text", 415, "unsupported_file");
}

/* ─── extraction ───────────────────────────────────────────────────────── */

const EXTRACT_SYSTEM = [
  "You extract key commercial terms from a contract for a contract-management system. A human reviews every value before it is saved.",
  "Return ONLY a JSON object with these optional keys (omit anything not stated in the text; never guess):",
  `title (string), contract_type (one of ${CONTRACT_TYPES.join("|")}), counterparty_name (string), value_minor (integer total contract value in minor currency units, e.g. cents),`,
  "currency (ISO 4217), start_date and end_date (YYYY-MM-DD), auto_renew (boolean), renewal_term_months (integer), notice_period_days (integer), governing_law (string), payment_terms (short string),",
  `obligations (array of {kind: ${OBLIGATION_KINDS.join("|")}, title, detail, due_date YYYY-MM-DD or null}) for payment terms, SLAs, deliverables, renewal and notice dates,`,
  "clauses (array of {title, category, excerpt}) for the notable clauses (liability, indemnity, termination, confidentiality, IP, payment).",
].join("\n");

export async function extractTermsFromText(dataId: string, text: string): Promise<ExtractedTerms> {
  const body = text.trim();
  if (!body) throw new ContractError("The contract text is empty");
  const raw = await meteredComplete(
    dataId,
    "generate",
    [
      { role: "system", content: `${EXTRACT_SYSTEM}\n\n${UNTRUSTED_PREAMBLE}` },
      { role: "user", content: `Extract the terms from this contract:\n\n${wrapUntrusted("third_party_contract", body, { maxChars: MAX_TEXT })}` },
    ],
    { maxTokens: 2000, temperature: 0 }
  );
  const terms = validateExtraction(parseModelJson(raw));
  if (!terms) throw new ContractError("The model did not return usable terms; try again or enter them manually", 502, "bad_model_output");
  return terms;
}

export async function extractTerms(dataId: string, input: { text?: string; attachment_id?: string }, canView?: (area: Area) => boolean): Promise<ExtractedTerms & { source: "text" | "attachment"; chars: number }> {
  const text = input.text?.trim() ? input.text : input.attachment_id ? await attachmentText(dataId, input.attachment_id, canView) : "";
  const terms = await extractTermsFromText(dataId, text);
  return { ...terms, source: input.text?.trim() ? "text" : "attachment", chars: text.length };
}

/* ─── risk flags ───────────────────────────────────────────────────────── */

export interface RiskReview {
  flags: RiskFlag[];
  ai_used: boolean;
  notes_saved: boolean;
}

/**
 * Compare the contract body with the approved clause library: deterministic
 * "missing standard clause" flags, plus (when an LLM is configured) model
 * flags where the wording falls outside the library's fallback positions.
 */
export async function riskReview(dataId: string, contractId: string, opts: { saveNotes?: boolean; useAi?: boolean; actorId?: string | null } = {}): Promise<RiskReview> {
  const c = await requireContract(dataId, contractId);
  if (!c.document_id) throw new ContractError("The contract has no document to review");
  const doc = await getDocument(dataId, c.document_id);
  if (!doc) throw new ContractError("The contract document no longer exists", 404, "not_found");
  const library = (await listClauses(dataId)).filter((l) => l.approved);
  const flags: RiskFlag[] = missingLibraryClauses(doc.body_md, library);
  let aiUsed = false;
  if (opts.useAi !== false && library.length > 0) {
    const positions = library
      .slice(0, 40)
      .map((l) => `### ${l.title} (${l.category})\nStandard: ${l.body_md.slice(0, 1200)}\nAcceptable fallbacks:\n${l.fallback_positions.map((f) => `- ${f.slice(0, 600)}`).join("\n") || "- (none: standard wording only)"}`)
      .join("\n\n");
    const raw = await meteredComplete(
      dataId,
      "generate",
      [
        {
          role: "system",
          content:
            "You review a contract against an organisation's clause playbook. For each clause in the contract that deviates beyond the standard wording AND every acceptable fallback, " +
            'return a flag. Return ONLY JSON: {"flags":[{"clause":string,"severity":"low"|"medium"|"high","issue":string,"suggested_fallback":string|null}]}. ' +
            "Use high only for uncapped liability, unilateral termination, IP assignment away from the organisation, or missing payment protection. These are draft notes for a lawyer, not legal advice.\n\n" +
            UNTRUSTED_PREAMBLE,
        },
        { role: "user", content: `Playbook (trusted, written by the organisation):\n\n${positions}\n\nContract to review:\n\n${wrapUntrusted("contract_body", doc.body_md, { maxChars: MAX_TEXT })}` },
      ],
      { maxTokens: 1800, temperature: 0 }
    );
    flags.push(...validateRiskFlags(parseModelJson(raw)));
    aiUsed = true;
  }
  let saved = false;
  if (opts.saveNotes) {
    const note = riskNotes(flags);
    await query(`UPDATE contracts SET notes = $3, updated_at = NOW() WHERE user_id = $1 AND id = $2`, [dataId, contractId, [c.notes?.trim(), note].filter(Boolean).join("\n\n").slice(0, 20_000)]);
    saved = true;
  }
  return { flags, ai_used: aiUsed, notes_saved: saved };
}
