import { PdfDocument, type PdfPage, type Rgb } from "@/lib/pdf/writer";
import { encodeQr, type QrMatrix } from "@/lib/qr/encode";
import { formatMoney } from "@/lib/money/items";
import { eventLocationText, formatEventWhen, formatTicketCode, TICKET_STATUS_LABEL, type EventDTO, type TicketDTO } from "./pure";
import { signTicketPayload } from "./qr-sign";

/**
 * Printable tickets: one A5 page per seat with the signed QR (drawn as filled
 * rectangles, one per horizontal run of dark modules), the human code for
 * manual entry, holder, type and event details. Apple/Google wallet passes are
 * out of scope (they need platform signing certificates); the PDF and the
 * /tickets page are the portable formats.
 */

const INK: Rgb = [0.1, 0.1, 0.12];
const MUTED: Rgb = [0.42, 0.42, 0.46];
const RULE: Rgb = [0.85, 0.85, 0.88];

export function drawQr(page: PdfPage, m: QrMatrix, x: number, y: number, sizePt: number): void {
  const quiet = 4;
  const cell = sizePt / (m.size + quiet * 2);
  page.rect(x, y, sizePt, sizePt, { fill: [1, 1, 1] });
  for (let r = 0; r < m.size; r++) {
    let c = 0;
    while (c < m.size) {
      if (!m.modules[r][c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < m.size && m.modules[r][c]) c++;
      page.rect(x + (start + quiet) * cell, y + (r + quiet) * cell, (c - start) * cell, cell, { fill: [0, 0, 0] });
    }
  }
}

export function renderTicketsPdf(event: EventDTO, tickets: readonly TicketDTO[], org: { name: string }): Uint8Array {
  const doc = new PdfDocument({ width: 420, height: 595, title: `Tickets — ${event.title}`, author: org.name, subject: "Event tickets" });
  const when = formatEventWhen(event);
  const where = eventLocationText(event);
  for (const t of tickets) {
    const page = doc.addPage();
    const left = 36;
    const width = 420 - 72;
    page.text(left, 48, org.name, { size: 10, color: MUTED });
    const title = page.textBlock(left, 72, event.title, { size: 18, font: "Helvetica-Bold", color: INK, maxWidth: width, maxLines: 3 });
    let y = title.nextY + 6;
    y = page.textBlock(left, y, when, { size: 10, color: INK, maxWidth: width, maxLines: 2 }).nextY + 2;
    y = page.textBlock(left, y, where, { size: 10, color: INK, maxWidth: width, maxLines: 3 }).nextY + 10;
    page.line(left, y, left + width, y, { color: RULE });
    y += 18;
    page.text(left, y, "Ticket holder", { size: 8, color: MUTED });
    page.text(left + width / 2, y, "Ticket", { size: 8, color: MUTED });
    y += 14;
    page.text(left, y, t.holder_name.slice(0, 40), { size: 12, font: "Helvetica-Bold", color: INK });
    page.text(left + width / 2, y, (t.ticket_type_name ?? "Ticket").slice(0, 36), { size: 12, font: "Helvetica-Bold", color: INK });
    y += 16;
    page.text(left, y, `Seat ${t.seat_no}`, { size: 9, color: MUTED });
    page.text(left + width / 2, y, t.price_minor > 0 ? formatMoney(t.price_minor, t.currency) : "Free", { size: 9, color: MUTED });
    y += 18;
    const qrSize = 210;
    const qx = (420 - qrSize) / 2;
    if (t.status === "valid" || t.status === "checked_in") {
      drawQr(page, encodeQr(signTicketPayload(t.code), { ecc: "M" }), qx, y, qrSize);
    } else {
      page.rect(qx, y, qrSize, qrSize, { stroke: RULE, width: 1 });
      page.text(210, y + qrSize / 2, TICKET_STATUS_LABEL[t.status].toUpperCase(), { size: 20, font: "Helvetica-Bold", color: MUTED, align: "center" });
    }
    y += qrSize + 22;
    page.text(210, y, formatTicketCode(t.code), { size: 16, font: "Helvetica-Bold", color: INK, align: "center" });
    y += 14;
    page.text(210, y, "Show this code at the door. One entry per ticket.", { size: 8, color: MUTED, align: "center" });
    if (event.refund_policy) page.textBlock(left, 540, `Refunds: ${event.refund_policy}`, { size: 7, color: MUTED, maxWidth: width, maxLines: 3 });
  }
  return doc.render();
}
