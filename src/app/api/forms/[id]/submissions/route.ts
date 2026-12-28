import { NextResponse, type NextRequest } from "next/server";
import { recordAudit } from "@/lib/audit";
import { toCsv } from "@/lib/export/csv";
import { listSubmissions, requireForm } from "@/lib/forms/store";
import { answerText, SUBMISSION_STATUSES, wantedParams, type SubmissionStatus } from "@/lib/forms/types";
import { decodeCursor, page } from "@/lib/public-api/pagination";
import { idParam, salesError, salesScope } from "@/lib/sales/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CSV_LIMIT = 5000;

/** GET /api/forms/[id]/submissions?status=&cursor=&format=csv */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const s = await salesScope(false);
  if (!s.ok) return s.res;
  try {
    const id = await idParam(ctx);
    const form = await requireForm(s.scope.dataId, id);
    const p = new URL(req.url).searchParams;
    const raw = p.get("status");
    const status = raw && (SUBMISSION_STATUSES as readonly string[]).includes(raw) ? (raw as SubmissionStatus) : null;
    if (p.get("format") === "csv") {
      const rows = await listSubmissions(s.scope.dataId, { form_id: id, status, limit: CSV_LIMIT });
      const fields = form.definition.steps.flatMap((st) => st.fields).filter((f) => f.type !== "hidden");
      const params = wantedParams(form.definition);
      const csv = toCsv(
        rows.map((r) => ({
          received: r.created_at,
          status: r.status,
          contact: r.contact_name,
          new_contact: r.contact_created ? "yes" : "no",
          ...Object.fromEntries(fields.map((f) => [`a_${f.key}`, f.type === "file" ? r.files[f.key]?.name ?? "" : answerText(r.answers[f.key])])),
          ...Object.fromEntries(params.map((k) => [`u_${k}`, r.utm[k] ?? ""])),
        })),
        [
          { key: "received", label: "Received" },
          { key: "status", label: "Status" },
          { key: "contact", label: "Contact" },
          { key: "new_contact", label: "New contact" },
          ...fields.map((f) => ({ key: `a_${f.key}`, label: f.label })),
          ...params.map((k) => ({ key: `u_${k}`, label: k })),
        ],
        { bom: true }
      );
      void recordAudit(s.scope, { action: "form.export", entity: "form", entityId: id, after: { rows: rows.length }, req });
      return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${form.slug}-submissions.csv"`, "Cache-Control": "no-store" } });
    }
    const limit = Math.min(Math.max(Number(p.get("limit")) || 50, 1), 200);
    const rows = await listSubmissions(s.scope.dataId, { form_id: id, status, cursor: decodeCursor(p.get("cursor")), limit: limit + 1 });
    const out = page(rows, limit, (r) => ({ created_at: r.created_at, id: r.id }));
    return NextResponse.json({ submissions: out.data, next_cursor: out.next_cursor });
  } catch (err) {
    return salesError(err, "form.submissions.GET");
  }
}
