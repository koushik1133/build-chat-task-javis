import { NextResponse, type NextRequest } from "next/server";
import { hrError, hrScope } from "@/lib/recruiting/http";
import { cappedRequest, isBodyTooLarge } from "@/lib/attachments/body-limit";
import { MAX_ATTACHMENT_BYTES } from "@/lib/attachments/types";
import { EmployeeDocMetaSchema, listEmployeeDocs, uploadEmployeeDoc } from "@/lib/people/documents";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/people/documents?staff_id= — admins: all; the employee: their own visible documents; others: 404. */
export async function GET(req: NextRequest) {
  const s = await hrScope({ area: null, edit: false, bucket: "people" });
  if (!s.ok) return s.res;
  try {
    const staffId = req.nextUrl.searchParams.get("staff_id")?.slice(0, 100) ?? "";
    if (!staffId) return NextResponse.json({ error: "bad_request", detail: "staff_id is required" }, { status: 400 });
    return NextResponse.json({ documents: await listEmployeeDocs(s.scope.dataId, staffId, { userId: s.scope.userId, role: s.scope.role }) });
  } catch (err) {
    return hrError(err, "people.documents.GET");
  }
}

/** POST /api/people/documents — multipart: file, staff_id, kind, title, employee_visible?, expires_on? (owners/admins). */
export async function POST(req: NextRequest) {
  const s = await hrScope({ area: null, edit: true, bucket: "people" });
  if (!s.ok) return s.res;
  let tooLarge = false;
  const form = await cappedRequest(req, MAX_ATTACHMENT_BYTES + 64 * 1024)
    .formData()
    .catch((err: unknown) => {
      tooLarge = isBodyTooLarge(err);
      return null;
    });
  if (tooLarge) return NextResponse.json({ error: "payload_too_large", detail: "File must be 20 MB or smaller" }, { status: 413 });
  if (!form) return NextResponse.json({ error: "invalid_body", detail: "multipart/form-data expected" }, { status: 400 });
  const file = form.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "invalid_body", detail: "file is required" }, { status: 400 });
  const vis = form.get("employee_visible");
  const meta = EmployeeDocMetaSchema.safeParse({
    staff_id: form.get("staff_id"),
    kind: form.get("kind") ?? undefined,
    title: form.get("title"),
    employee_visible: vis === "true" || vis === "on",
    expires_on: typeof form.get("expires_on") === "string" && form.get("expires_on") ? form.get("expires_on") : null,
  });
  if (!meta.success) return NextResponse.json({ error: "invalid_body", detail: meta.error.flatten() }, { status: 400 });
  try {
    const doc = await uploadEmployeeDoc(s.scope.dataId, meta.data, { name: file.name, type: file.type || null, bytes: Buffer.from(await file.arrayBuffer()) }, { userId: s.scope.userId, role: s.scope.role });
    return NextResponse.json({ document: doc }, { status: 201 });
  } catch (err) {
    return hrError(err, "people.documents.POST");
  }
}
