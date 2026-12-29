/** Label choices shared by the dialog and the server. No server code here. */

export const LABEL_MAX = 500;
export const LABEL_LAYOUTS = ["a4-65", "letter-30", "roll-50x25"] as const;
export type LabelLayout = (typeof LABEL_LAYOUTS)[number];
export const LABEL_LAYOUT_NAMES: Record<LabelLayout, string> = {
  "a4-65": "A4 sheet, 65 labels (38 × 21 mm)",
  "letter-30": "US Letter sheet, 30 labels (2⅝ × 1 in)",
  "roll-50x25": "Label printer roll (50 × 25 mm)",
};

/** What a scan of this item gives the till: its barcode, else its SKU. */
export const labelCode = (p: { barcode?: string | null; sku?: string | null }): string => p.barcode?.trim() || p.sku?.trim() || "";

/** One label for each unit on the shelf. Nothing in stock, or stock not tracked, gives none. */
export const stockCopies = (p: { track_stock: boolean; stock_on_hand: number }): number => (p.track_stock ? Math.min(LABEL_MAX, Math.max(0, Math.floor(p.stock_on_hand))) : 0);
