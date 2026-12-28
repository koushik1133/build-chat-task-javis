import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { cappedRequest, isBodyTooLarge } from "@/lib/attachments/body-limit";
import { AttachmentError, uploadAttachment } from "@/lib/attachments/store";
import { parseBody } from "@/lib/money/http";
import { NO_STORE, propertyErrorResponse, propertyRateLimit } from "@/lib/property/http";
import { signInspection } from "@/lib/property/inspections";
import { createFromPortal, listMaintenance } from "@/lib/property/maintenance";
import { portalRental } from "@/lib/property/portal";
import { PortalMaintenance, Signature } from "@/lib/property/pure";
import { authPortalToken, clientIp } from "@/lib/portal-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ token: string }> };
const MAX_PHOTO = 10 * 1024 * 1024;
const Body = z.discriminatedUnion("action", [
  PortalMaintenance.extend({ action: z.literal("report") }).strict(),
  z.object({ action: z.literal("sign_inspection"), inspection_id: z.string().min(1).max(100), signature: Signature }).strict(),
]);

/** GET — the tenant's leases, balance, repairs and inspections. */
export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await propertyRateLimit(req, "portal", 60);
    if (limited) return limited;
    const auth = await authPortalToken((await ctx.params).token);
    if (!auth) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    return NextResponse.json(await portalRental(auth.dataId, auth.contactId), { headers: NO_STORE });
  } catch (err) {
    return propertyErrorResponse(err, "property.portal.GET");
  }
}

/** POST — report a repair, or sign an inspection. A multipart body adds a photo to one of the tenant's own requests. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const limited = await propertyRateLimit(req, "portal-write", 20);
    if (limited) return limited;
    const auth = await authPortalToken((await ctx.params).token);
    if (!auth) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
    if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) return await addPhoto(req, auth.dataId, auth.contactId);
    const body = await parseBody(req, Body, 16_000);
    if (!body.ok) return body.res;
    if (body.data.action === "sign_inspection") {
      await signInspection(auth.dataId, body.data.inspection_id, body.data.signature, { contactId: auth.contactId, ip: clientIp(req) });
      return NextResponse.json({ ok: true }, { headers: NO_STORE });
    }
    const { lease_id, title, description, category, priority } = body.data;
    const r = await createFromPortal(auth.dataId, auth.contactId, { lease_id, title, description, category, priority });
    return NextResponse.json({ ok: true, id: r.id }, { status: 201, headers: NO_STORE });
  } catch (err) {
    return propertyErrorResponse(err, "property.portal.POST");
  }
}

async function addPhoto(req: NextRequest, dataId: string, contactId: string): Promise<NextResponse> {
  let tooLarge = false;
  const form = await cappedRequest(req, MAX_PHOTO + 64 * 1024)
    .formData()
    .catch((err: unknown) => {
      tooLarge = isBodyTooLarge(err);
      return null;
    });
  if (tooLarge) return NextResponse.json({ error: "payload_too_large" }, { status: 413, headers: NO_STORE });
  const file = form?.get("photo");
  const id = form?.get("request_id");
  if (!(file instanceof File) || file.size === 0 || typeof id !== "string") return NextResponse.json({ error: "invalid_body" }, { status: 400, headers: NO_STORE });
  if (!file.type.startsWith("image/")) return NextResponse.json({ error: "not_an_image" }, { status: 415, headers: NO_STORE });
  const own = (await listMaintenance(dataId, { contactId })).find((m) => m.id === id && !["done", "declined", "cancelled"].includes(m.status));
  if (!own) return NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  try {
    await uploadAttachment(dataId, { entityKind: "maintenance_request", entityId: own.id, fileName: file.name, declaredType: file.type, bytes: Buffer.from(await file.arrayBuffer()), visibility: "portal" });
  } catch (err) {
    if (err instanceof AttachmentError) return NextResponse.json({ error: "file_rejected", detail: err.message }, { status: err.status, headers: NO_STORE });
    throw err;
  }
  return NextResponse.json({ ok: true }, { status: 201, headers: NO_STORE });
}
