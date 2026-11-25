import { NextResponse, type NextRequest } from "next/server";
import { cappedRequest, isBodyTooLarge } from "@/lib/attachments/body-limit";
import { MAX_RECEIPT_BYTES } from "./types";

/** Multipart receipt upload with a streaming byte cap (the parse aborts past 10 MB + overhead). */
export async function readReceiptForm(req: NextRequest): Promise<{ ok: true; file: { name: string; type: string | null; bytes: Buffer }; fields: Record<string, string> } | { ok: false; res: NextResponse }> {
  const cap = MAX_RECEIPT_BYTES + 64 * 1024;
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > cap) return { ok: false, res: NextResponse.json({ error: "payload_too_large", detail: "Receipts must be 10 MB or smaller." }, { status: 413 }) };
  let tooLarge = false;
  const form = await cappedRequest(req, cap)
    .formData()
    .catch((err: unknown) => {
      tooLarge = isBodyTooLarge(err);
      return null;
    });
  if (tooLarge) return { ok: false, res: NextResponse.json({ error: "payload_too_large", detail: "Receipts must be 10 MB or smaller." }, { status: 413 }) };
  if (!form) return { ok: false, res: NextResponse.json({ error: "invalid_body", detail: "multipart/form-data expected" }, { status: 400 }) };
  const file = form.get("file");
  if (!(file instanceof File)) return { ok: false, res: NextResponse.json({ error: "invalid_body", detail: "file is required" }, { status: 400 }) };
  if (file.size > MAX_RECEIPT_BYTES) return { ok: false, res: NextResponse.json({ error: "payload_too_large", detail: "Receipts must be 10 MB or smaller." }, { status: 413 }) };
  const fields: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (k !== "file" && typeof v === "string") fields[k] = v.slice(0, 200);
  return { ok: true, file: { name: file.name || "receipt", type: file.type || null, bytes: Buffer.from(await file.arrayBuffer()) }, fields };
}
