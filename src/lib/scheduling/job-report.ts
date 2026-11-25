import { PdfDocument } from "@/lib/pdf/writer";
import { Flow, INK, MUTED, RULE, drawFooters, drawHeader, drawSection, fmtDateOnly, type DocBranding } from "@/lib/pdf/quote-document";
import type { ChecklistItem, JobSignature } from "./pure";

/** Field service job report — pure renderer: job facts in, PDF bytes out. */

export interface JobReportInput {
  number: string;
  title: string;
  description: string | null;
  customer: string | null;
  address: string;
  technicians: string[];
  scheduled: string | null;
  enRouteAt: string | null;
  onSiteAt: string | null;
  completedAt: string | null;
  labourMinutes: number;
  checklist: ChecklistItem[];
  parts: Array<{ name: string; qty: number }>;
  photos: Array<{ file_name: string; item: string | null }>;
  signature: JobSignature | null;
  timezone: string;
}

function hexColor(c: string | null | undefined): readonly [number, number, number] {
  if (!c || !/^#[0-9a-f]{6}$/i.test(c)) return [0.16, 0.47, 0.84];
  return [parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255];
}

function fmtAt(iso: string | null, tz: string): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
  } catch {
    return iso;
  }
}

/** Parse "M x y L x y" path data into polylines (only M/L, which is what the signature pad emits). */
export function pathToPolylines(path: string): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  const re = /([MLml])\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/g;
  let m: RegExpExecArray | null;
  let cur: Array<[number, number]> | null = null;
  while ((m = re.exec(path))) {
    const x = Number(m[2]);
    const y = Number(m[3]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const cmd = m[1];
    const last = cur && cur.length > 0 ? cur[cur.length - 1] : null;
    const pt: [number, number] = cmd === "l" || cmd === "m" ? (last ? [last[0] + x, last[1] + y] : [x, y]) : [x, y];
    if (cmd === "M" || cmd === "m") {
      cur = [pt];
      out.push(cur);
    } else if (cur) cur.push(pt);
  }
  return out;
}

export function renderJobReportPdf(input: JobReportInput, branding: DocBranding): Uint8Array {
  const brand = branding.brand_name?.trim() || "Service report";
  const accent = hexColor(branding.primary_color);
  const doc = new PdfDocument({ title: `Job report ${input.number}`, author: brand, subject: input.title });
  const meta: Array<[string, string]> = [
    ["Completed", fmtDateOnly(input.completedAt)],
    ["Labour", `${Math.floor(input.labourMinutes / 60)}h ${input.labourMinutes % 60}m`],
  ];
  const flow = new Flow(doc, (p) => drawHeader(p, { brand, kindLabel: "JOB REPORT", number: input.number, accent, meta }, 48));

  const facts: Array<[string, string]> = [
    ["Job", input.title],
    ["Customer", input.customer ?? "—"],
    ["Site", input.address || "—"],
    ["Technicians", input.technicians.join(", ") || "—"],
    ["Scheduled", fmtAt(input.scheduled, input.timezone)],
    ["En route", fmtAt(input.enRouteAt, input.timezone)],
    ["On site", fmtAt(input.onSiteAt, input.timezone)],
    ["Completed", fmtAt(input.completedAt, input.timezone)],
  ];
  for (const [k, v] of facts) {
    flow.ensure(16);
    flow.page.text(flow.margin, flow.y, k, { size: 9, color: MUTED });
    const { nextY } = flow.page.textBlock(flow.margin + 90, flow.y, v, { size: 9.5, maxWidth: flow.width - 90, color: INK, maxLines: 3 });
    flow.y = Math.max(nextY, flow.y + 14);
  }
  flow.gap(8);
  if (input.description) drawSection(flow, "Work description", input.description);

  if (input.checklist.length > 0) {
    flow.ensure(30);
    flow.page.text(flow.margin, flow.y, "CHECKLIST", { size: 8, font: "Helvetica-Bold", color: MUTED });
    flow.y += 14;
    for (const item of input.checklist) {
      flow.ensure(28);
      flow.page.text(flow.margin, flow.y, item.done ? "[x]" : "[ ]", { size: 9.5, font: "Helvetica-Bold", color: INK });
      const label = `${item.label}${item.required ? " (required)" : ""}${item.photo_ids.length ? ` · ${item.photo_ids.length} photo${item.photo_ids.length === 1 ? "" : "s"}` : ""}`;
      const r = flow.page.textBlock(flow.margin + 24, flow.y, label, { size: 9.5, maxWidth: flow.width - 24, color: INK });
      flow.y = r.nextY;
      if (item.notes) {
        const n = flow.page.textBlock(flow.margin + 24, flow.y, item.notes, { size: 8.5, maxWidth: flow.width - 24, color: MUTED, maxLines: 6 });
        flow.y = n.nextY;
      }
      flow.gap(4);
    }
    flow.gap(8);
  }

  if (input.parts.length > 0) {
    flow.ensure(30);
    flow.page.text(flow.margin, flow.y, "PARTS USED", { size: 8, font: "Helvetica-Bold", color: MUTED });
    flow.y += 14;
    for (const p of input.parts) {
      flow.ensure(14);
      flow.page.text(flow.margin, flow.y, p.name, { size: 9.5, color: INK });
      flow.page.text(flow.right, flow.y, `× ${p.qty}`, { size: 9.5, color: INK, align: "right" });
      flow.y += 14;
    }
    flow.gap(8);
  }

  if (input.photos.length > 0) {
    drawSection(flow, "Photos on file", input.photos.map((p) => `• ${p.file_name}${p.item ? ` (${p.item})` : ""}`).join("\n"));
  }

  flow.ensure(130);
  flow.page.text(flow.margin, flow.y, "CUSTOMER SIGN-OFF", { size: 8, font: "Helvetica-Bold", color: MUTED });
  flow.y += 12;
  const boxTop = flow.y;
  const boxW = 240;
  const boxH = 80;
  flow.page.rect(flow.margin, boxTop, boxW, boxH, { stroke: RULE, width: 0.75 });
  const sig = input.signature;
  if (sig?.svg_path) {
    const lines = pathToPolylines(sig.svg_path);
    const pts = lines.flat();
    if (pts.length > 0) {
      const minX = Math.min(...pts.map((p) => p[0]));
      const maxX = Math.max(...pts.map((p) => p[0]));
      const minY = Math.min(...pts.map((p) => p[1]));
      const maxY = Math.max(...pts.map((p) => p[1]));
      const scale = Math.min((boxW - 16) / Math.max(1, maxX - minX), (boxH - 16) / Math.max(1, maxY - minY));
      for (const line of lines) {
        for (let i = 1; i < line.length; i++) {
          const [x1, y1] = line[i - 1];
          const [x2, y2] = line[i];
          flow.page.line(flow.margin + 8 + (x1 - minX) * scale, boxTop + 8 + (y1 - minY) * scale, flow.margin + 8 + (x2 - minX) * scale, boxTop + 8 + (y2 - minY) * scale, { width: 1.2, color: INK });
        }
      }
    }
  } else if (sig) {
    flow.page.text(flow.margin + 12, boxTop + boxH / 2 + 6, sig.name, { size: 18, font: "Helvetica-Oblique", color: INK });
  }
  flow.y = boxTop + boxH + 14;
  flow.page.text(flow.margin, flow.y, sig ? `Signed by ${sig.name}${sig.typed ? " (typed confirmation)" : ""} · ${fmtAt(sig.signed_at, input.timezone)}` : "Not signed", { size: 9, color: sig ? INK : MUTED });
  flow.y += 14;

  drawFooters(doc, `${brand} · Job ${input.number}`, flow.margin);
  return doc.render();
}
