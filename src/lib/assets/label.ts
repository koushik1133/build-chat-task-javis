import { createHash } from "crypto";
import { PdfDocument } from "@/lib/pdf/writer";
import type { BuiltPdf } from "@/lib/pdf/documents";
import { code128B, code128Encodable } from "./pure";
import type { AssetDTO } from "./assets";

/**
 * Asset labels: one 4×2 inch label per asset (PDF page) with the asset name,
 * code, serial and a Code 128-B barcode of the asset code (scanners resolve
 * the code via search or `/assets?asset=<code>`); the full link is printed as
 * text. A QR code would need a Reed-Solomon encoder; Code 128 is enough for
 * the short asset code and keeps this dependency-free.
 */

const W = 288;
const H = 144;

function appOrigin(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

export function assetLabelUrl(a: Pick<AssetDTO, "code">): string {
  return `${appOrigin()}/assets?asset=${encodeURIComponent(a.code)}`;
}

export function buildAssetLabelsPdf(assets: ReadonlyArray<AssetDTO>, orgName = "KernelHub"): BuiltPdf {
  const doc = new PdfDocument({ width: W, height: H, title: assets.length === 1 ? `Asset label ${assets[0].code}` : "Asset labels", producer: "KernelHub PDF" });
  for (const a of assets) {
    const page = doc.addPage();
    page.rect(4, 4, W - 8, H - 8, { stroke: [0.6, 0.6, 0.6], width: 0.5 });
    page.text(12, 22, a.name.slice(0, 40), { size: 11, font: "Helvetica-Bold" });
    page.text(W - 12, 22, orgName.slice(0, 30), { size: 7, align: "right", color: [0.4, 0.4, 0.4] });
    page.text(12, 35, [a.category, a.serial_number ? `S/N ${a.serial_number}` : null].filter(Boolean).join(" · ").slice(0, 60), { size: 8, color: [0.3, 0.3, 0.3] });
    if (code128Encodable(a.code)) {
      const modules = code128B(a.code);
      const total = modules.reduce((s, m) => s + m, 0);
      const quiet = 10;
      const unit = Math.min((W - 24 - quiet * 2) / total, 1.6);
      let x = (W - total * unit) / 2;
      modules.forEach((m, i) => {
        if (i % 2 === 0) page.rect(x, 44, m * unit, 52, { fill: [0, 0, 0] });
        x += m * unit;
      });
    }
    page.text(W / 2, 110, a.code, { size: 12, font: "Helvetica-Bold", align: "center" });
    page.text(W / 2, 126, assetLabelUrl(a).slice(0, 70), { size: 6.5, align: "center", color: [0.35, 0.35, 0.35] });
  }
  const bytes = doc.render();
  return { bytes, filename: assets.length === 1 ? `asset-${assets[0].code}.pdf` : "asset-labels.pdf", hash: createHash("sha256").update(bytes).digest("hex"), signed: false };
}
