import { createHash, randomBytes, randomUUID } from "crypto";
import { query, queryOne } from "@/lib/dsql";
import { emitEvent } from "@/lib/events/bus";
import { nextDocNumber } from "@/lib/docs/numbering";
import { getCustomerBranding } from "@/lib/branding";
import { PdfDocument, type Rgb } from "@/lib/pdf/writer";
import { appOrigin } from "@/lib/share-tokens";

/** Completion certificates: numbered per org, public verification code, PDF rendering. */

export interface CertificateRow {
  id: string;
  user_id: string;
  enrollment_id: string;
  course_id: string;
  contact_id: string | null;
  staff_id: string | null;
  number: string;
  verification_code: string;
  learner_name: string;
  course_title: string;
  issued_at: string | Date;
  revoked_at: string | Date | null;
}
const CERT_COLS = "id, user_id, enrollment_id, course_id, contact_id, staff_id, number, verification_code, learner_name, course_title, issued_at, revoked_at";

/** Unambiguous alphabet (no 0/O/1/I). 12 chars ≈ 60 bits. */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function newVerificationCode(): string {
  const bytes = randomBytes(12);
  let out = "";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out;
}

export function isVerificationCode(v: string): boolean {
  return /^[23456789A-HJ-NP-Z]{12}$/.test(v);
}

export function verifyUrl(code: string): string {
  return `${appOrigin()}/learn/verify/${code}`;
}

export async function getCertificateForEnrollment(dataId: string, enrollmentId: string): Promise<CertificateRow | null> {
  return queryOne<CertificateRow>(`SELECT ${CERT_COLS} FROM course_certificates WHERE user_id = $1 AND enrollment_id = $2`, [dataId, enrollmentId]);
}

/** Idempotent per enrolment: a second call returns the existing certificate (created=false). */
export async function issueCertificate(
  dataId: string,
  e: { id: string; course_id: string; contact_id: string | null; staff_id: string | null },
  course: { title: string; certificate_title: string | null }
): Promise<{ certificate: CertificateRow; created: boolean }> {
  const existing = await getCertificateForEnrollment(dataId, e.id);
  if (existing) return { certificate: existing, created: false };
  const learner = e.contact_id
    ? await queryOne<{ name: string }>(`SELECT full_name AS name FROM crm_contacts WHERE user_id = $1 AND id = $2`, [dataId, e.contact_id])
    : await queryOne<{ name: string }>(`SELECT display_name AS name FROM staff_profiles WHERE user_id = $1 AND id = $2`, [dataId, e.staff_id]);
  const number = await nextDocNumber(dataId, "certificate");
  let row: CertificateRow | null = null;
  for (let i = 0; i < 3 && !row; i++) {
    const rows = await query<CertificateRow>(
      `INSERT INTO course_certificates (id, user_id, enrollment_id, course_id, contact_id, staff_id, number, verification_code, learner_name, course_title)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING RETURNING ${CERT_COLS}`,
      [randomUUID(), dataId, e.id, e.course_id, e.contact_id, e.staff_id, number, newVerificationCode(), (learner?.name || "Learner").slice(0, 200), (course.certificate_title || course.title).slice(0, 200)]
    );
    row = rows[0] ?? null;
    if (!row) {
      // Lost a race on the enrolment (someone else issued it) or hit a code collision: re-check.
      const again = await getCertificateForEnrollment(dataId, e.id);
      if (again) return { certificate: again, created: false };
    }
  }
  if (!row) throw new Error("certificate issue failed");
  await emitEvent(dataId, {
    type: "certificate.issued",
    entity: "course_certificate",
    entityId: row.id,
    data: { number: row.number, enrollment_id: e.id, course_id: e.course_id, contact_id: e.contact_id, staff_id: e.staff_id, verification_code: row.verification_code },
  });
  return { certificate: row, created: true };
}

export interface PublicVerification {
  valid: boolean;
  revoked: boolean;
  number: string;
  learner_name: string;
  course_title: string;
  issued_at: string;
  issuer: string;
}

/** Public lookup by verification code (no tenant context): the code alone identifies the certificate. */
export async function verifyCertificate(code: string): Promise<PublicVerification | null> {
  const c = code.trim().toUpperCase();
  if (!isVerificationCode(c)) return null;
  const row = await queryOne<CertificateRow & { org_name: string | null }>(
    `SELECT cc.id, cc.user_id, cc.enrollment_id, cc.course_id, cc.contact_id, cc.staff_id, cc.number, cc.verification_code, cc.learner_name, cc.course_title, cc.issued_at, cc.revoked_at, o.name AS org_name
       FROM course_certificates cc LEFT JOIN organizations o ON o.owner_user_id = cc.user_id WHERE cc.verification_code = $1 LIMIT 1`,
    [c]
  );
  if (!row) return null;
  return {
    valid: !row.revoked_at,
    revoked: Boolean(row.revoked_at),
    number: row.number,
    learner_name: row.learner_name,
    course_title: row.course_title,
    issued_at: new Date(row.issued_at).toISOString(),
    issuer: row.org_name ?? "",
  };
}

function hexToRgb(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0.2, 0.2, 0.2];
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Printable latin-1 only: the PDF writer uses the standard Helvetica encoding. */
function pdfSafe(s: string): string {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
}

export async function renderCertificatePdf(dataId: string, cert: CertificateRow, timezone = "UTC"): Promise<{ bytes: Uint8Array; filename: string; hash: string }> {
  const branding = await getCustomerBranding(dataId);
  const color = hexToRgb(branding.primary_color);
  const doc = new PdfDocument({ width: 792, height: 612, title: `Certificate ${cert.number}`, author: branding.brand_name, subject: cert.course_title });
  const p = doc.addPage();
  const W = 792;
  const grey: Rgb = [0.4, 0.4, 0.45];
  p.rect(24, 24, W - 48, 612 - 48, { stroke: color, width: 3 });
  p.rect(36, 36, W - 72, 612 - 72, { stroke: [0.85, 0.85, 0.88], width: 0.75 });
  p.text(W / 2, 110, pdfSafe(branding.brand_name).toUpperCase(), { size: 13, font: "Helvetica-Bold", color, align: "center" });
  p.text(W / 2, 175, "Certificate of Completion", { size: 34, font: "Helvetica-Bold", align: "center" });
  p.text(W / 2, 225, "This certifies that", { size: 13, color: grey, align: "center" });
  p.text(W / 2, 280, pdfSafe(cert.learner_name), { size: 30, font: "Helvetica-Bold", align: "center" });
  p.line(W / 2 - 200, 295, W / 2 + 200, 295, { color: [0.8, 0.8, 0.83], width: 0.75 });
  p.text(W / 2, 330, "has successfully completed", { size: 13, color: grey, align: "center" });
  p.textBlock(W / 2, 370, pdfSafe(cert.course_title), { size: 20, font: "Helvetica-Bold", align: "center", maxWidth: 600, maxLines: 2 });
  const date = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: timezone }).format(new Date(cert.issued_at));
  p.text(120, 480, date, { size: 12, align: "left" });
  p.line(120, 488, 300, 488, { color: [0.7, 0.7, 0.73] });
  p.text(120, 503, "Date issued", { size: 9, color: grey });
  p.text(W - 120, 480, cert.number, { size: 12, align: "right" });
  p.line(W - 300, 488, W - 120, 488, { color: [0.7, 0.7, 0.73] });
  p.text(W - 120, 503, "Certificate number", { size: 9, color: grey, align: "right" });
  p.text(W / 2, 545, pdfSafe(`Verify at ${verifyUrl(cert.verification_code)}  ·  Code ${cert.verification_code}`), { size: 9, color: grey, align: "center" });
  if (cert.revoked_at) p.text(W / 2, 75, "REVOKED", { size: 16, font: "Helvetica-Bold", color: [0.8, 0.1, 0.1], align: "center" });
  const bytes = doc.render();
  return { bytes, filename: `${cert.number}.pdf`, hash: createHash("sha256").update(bytes).digest("hex") };
}

export function certificatePdfResponse(built: { bytes: Uint8Array; filename: string; hash: string }): Response {
  const safe = built.filename.replace(/[^A-Za-z0-9._-]/g, "_");
  return new Response(Buffer.from(built.bytes), {
    status: 200,
    headers: { "Content-Type": "application/pdf", "Content-Length": String(built.bytes.byteLength), "Content-Disposition": `inline; filename="${safe}"`, "Cache-Control": "private, no-store", "X-Document-SHA256": built.hash },
  });
}
