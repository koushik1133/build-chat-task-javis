import { AttachmentError, openAttachment, uploadAttachment } from "@/lib/attachments/store";
import { resolveAttachmentType } from "@/lib/attachments/types";
import type { AttachmentDTO } from "@/lib/attachments/types";
import { UNTRUSTED_PREAMBLE, wrapUntrusted } from "@/lib/ai/untrusted";
import { assertAiRate } from "@/lib/llm/limits";
import { meteredComplete } from "@/lib/llm/metering";
import { minorDigitsFor } from "@/lib/money/minor";
import { SpendError } from "./errors";
import { extractReceiptFields, parseReceiptJson } from "./pure";
import { MAX_RECEIPT_BYTES, RECEIPT_TYPES, type ReceiptSuggestion } from "./types";

/**
 * Receipts: stored as attachments on the claim (`entity_kind = expense_claim`)
 * with the shared MIME sniffing and size checks, plus OCR-lite suggestions.
 *
 * Suggestion sources, best first:
 *   1. vision — only when the LLM router accepts images. `RouterMessage.content`
 *      is text-only today, so images fall through to manual entry.
 *   2. PDF text layer → heuristics, refined by the model when one is configured
 *      (the text is wrapped as untrusted data; the model output is parsed, never executed).
 *   3. manual — every field null.
 * Suggestions are never saved as item values without a person confirming them.
 */

/** The LLM router has no image content parts (RouterMessage content is a string). */
export const ROUTER_SUPPORTS_IMAGES = false;

export const EMPTY_SUGGESTION: ReceiptSuggestion = { source: "manual", merchant: null, date: null, total_minor: null, tax_minor: null, currency: null, needs_confirmation: true };

export function assertReceiptMeta(fileName: string, declaredType: string | null, size: number): void {
  if (size <= 0) throw new SpendError(400, "The receipt file is empty.");
  if (size > MAX_RECEIPT_BYTES) throw new SpendError(413, "Receipts must be 10 MB or smaller.");
  const t = resolveAttachmentType(declaredType, fileName);
  if (!t || !(RECEIPT_TYPES as readonly string[]).includes(t.mime)) throw new SpendError(415, "Receipts must be a PDF, PNG, JPEG or WebP file.");
}

/** Store the receipt on the claim (sniffed + hashed by the attachments module). */
export async function storeReceipt(dataId: string, claimId: string, file: { name: string; type: string | null; bytes: Buffer }, uploadedBy: string | null): Promise<AttachmentDTO> {
  assertReceiptMeta(file.name, file.type, file.bytes.length);
  try {
    return await uploadAttachment(dataId, { entityKind: "expense_claim", entityId: claimId, fileName: file.name, declaredType: file.type, bytes: file.bytes, uploadedBy, visibility: "internal" });
  } catch (err) {
    if (err instanceof AttachmentError) throw new SpendError(err.status, err.message);
    throw err;
  }
}

async function pdfText(bytes: Buffer): Promise<string> {
  try {
    const { pdfText: readPdf } = await import("@/lib/pdf-text");
    return await readPdf(bytes, { maxPages: 3, maxChars: 20_000, timeoutMs: 8_000 });
  } catch {
    return "";
  }
}

const SYSTEM = [
  UNTRUSTED_PREAMBLE,
  "",
  "You read the text layer of a purchase receipt and return ONLY a JSON object:",
  '{"merchant": string|null, "date": "YYYY-MM-DD"|null, "total": number|null, "tax": number|null, "currency": "ISO 4217"|null}',
  "Amounts are decimal numbers in the receipt currency (12.50, not cents). Use null for anything you cannot read. No prose.",
].join("\n");

/**
 * Suggestions for a stored receipt. `dataId` pays for the model call (metered,
 * budget-checked); any model error falls back to the heuristics.
 */
export async function suggestFromReceipt(dataId: string, bytes: Buffer, contentType: string): Promise<ReceiptSuggestion> {
  if (contentType.startsWith("image/")) {
    // Vision path: enable once ROUTER_SUPPORTS_IMAGES is true (router image parts). Until then: manual entry.
    return EMPTY_SUGGESTION;
  }
  if (contentType !== "application/pdf") return EMPTY_SUGGESTION;
  const text = await pdfText(bytes);
  if (!text.trim()) return EMPTY_SUGGESTION;
  return suggestFromText(dataId, text);
}

/** Heuristics on receipt text, refined by the model when available. */
export async function suggestFromText(dataId: string, text: string): Promise<ReceiptSuggestion> {
  const heuristic = extractReceiptFields(text, "pdf_text");
  try {
    await assertAiRate(dataId);
    const raw = await meteredComplete(
      dataId,
      "other",
      [
        { role: "system", content: SYSTEM },
        { role: "user", content: `Receipt text:\n${wrapUntrusted("receipt_text", text, { maxChars: 6000 })}` },
      ],
      { tier: "fast", maxTokens: 200, temperature: 0, timeoutMs: 15_000 }
    );
    const llm = parseReceiptJson(raw, "pdf_llm");
    if (!llm) return heuristic;
    // Both readings' amounts are in their own currency's minor units: keep the model's only together with its currency.
    if (llm.currency && heuristic.currency && minorDigitsFor(llm.currency) !== minorDigitsFor(heuristic.currency) && (llm.total_minor === null || llm.tax_minor === null)) return { ...heuristic, merchant: llm.merchant ?? heuristic.merchant, date: llm.date ?? heuristic.date };
    return {
      source: "pdf_llm",
      merchant: llm.merchant ?? heuristic.merchant,
      date: llm.date ?? heuristic.date,
      total_minor: llm.total_minor ?? heuristic.total_minor,
      tax_minor: llm.tax_minor ?? heuristic.tax_minor,
      currency: llm.currency ?? heuristic.currency,
      needs_confirmation: true,
    };
  } catch {
    // Not configured, over budget, timeout, bad output: the heuristics stand.
    return heuristic;
  }
}

/** Bytes (local storage) or a signed URL for a receipt on a claim. */
export async function openReceipt(dataId: string, claimId: string, attachmentId: string) {
  const opened = await openAttachment(dataId, attachmentId);
  if (!opened || opened.attachment.entity_kind !== "expense_claim" || opened.attachment.entity_id !== claimId) return null;
  return opened;
}
