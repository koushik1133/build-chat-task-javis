import { describe, expect, it } from "vitest";
import { pdfText, PdfTextError } from "@/lib/pdf-text";

/** Smallest valid one-page PDF with a text layer. */
function samplePdf(text: string): Buffer {
  const stream = `BT /F1 24 Tf 72 700 Td (${text}) Tj ET`;
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const at: number[] = [];
  objs.forEach((o, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}

async function codeOf(p: Promise<unknown>): Promise<string | null> {
  return p.then(() => null, (e: unknown) => (e instanceof PdfTextError ? e.code : String(e)));
}

describe("pdfText", () => {
  it("reads the text layer in a worker", async () => {
    expect((await pdfText(samplePdf("Hello receipts"))).trim()).toBe("Hello receipts");
  }, 20_000);

  it("caps the text it returns", async () => {
    expect((await pdfText(samplePdf("Hello receipts"), { maxChars: 5 })).length).toBeLessThanOrEqual(5);
  }, 20_000);

  it("rejects oversized and broken files", async () => {
    expect(await codeOf(pdfText(Buffer.alloc(2_000), { maxBytes: 1_000 }))).toBe("too_large");
    expect(await codeOf(pdfText(Buffer.from("not a pdf")))).toBe("parse_failed");
  }, 20_000);

  it("stops a parse that never yields, without blocking the event loop", async () => {
    let ticks = 0;
    const timer = setInterval(() => ticks++, 20);
    const t0 = Date.now();
    const code = await codeOf(pdfText(Buffer.from("x"), { timeoutMs: 400, workerSource: "for (;;) {}" }));
    clearInterval(timer);
    expect(code).toBe("timeout");
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(ticks).toBeGreaterThan(3);
  }, 20_000);

  it("time spent waiting for a worker counts, and slots are given back", async () => {
    const codes = await Promise.all(Array.from({ length: 6 }, () => codeOf(pdfText(Buffer.from("x"), { timeoutMs: 400, workerSource: "for (;;) {}" }))));
    expect(codes).toEqual(Array(6).fill("timeout"));
    expect((await pdfText(samplePdf("Still works"))).trim()).toBe("Still works");
  }, 20_000);
});
