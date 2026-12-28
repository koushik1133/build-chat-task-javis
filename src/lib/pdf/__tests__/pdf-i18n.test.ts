import { beforeEach, describe, expect, it, vi } from "vitest";

/* DB-backed builders are exercised with an in-memory stand-in (see "signed-quote locale"). */
const db = vi.hoisted(() => ({
  acceptance: null as Record<string, unknown> | null,
  updates: [] as Array<{ sql: string; params: unknown[] }>,
  failDocLocaleUpdate: false,
  recipientLocale: "fr",
}));

vi.mock("@/lib/dsql", () => ({
  queryOne: vi.fn(async (sql: string) => (sql.includes("FROM quote_acceptances") ? db.acceptance : null)),
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    if (db.failDocLocaleUpdate && sql.includes("doc_locale")) throw new Error('column "doc_locale" does not exist');
    db.updates.push({ sql, params });
    return [];
  }),
}));
vi.mock("@/lib/notifications/outbox", () => ({ enqueueNotification: vi.fn() }));
vi.mock("@/lib/share-tokens", () => ({ issueShareToken: vi.fn(), resolveShareToken: vi.fn() }));
vi.mock("@/lib/branding", () => ({ getBranding: vi.fn(async () => ({ brand_name: "Acme Studio", support_email: "help@acme.test", primary_color: "#2255aa" })) }));
vi.mock("@/lib/money/quotes", () => ({ businessName: vi.fn(async () => "Acme Studio") }));
vi.mock("@/lib/money/settings", () => ({ getBillingSettings: vi.fn(async () => null) }));
vi.mock("@/lib/money/tax-rates", () => ({ listTaxRates: vi.fn(async () => []) }));
vi.mock("@/lib/pdf/locale", () => ({ recipientPdfLocale: vi.fn(async () => db.recipientLocale) }));

import { PDF_LOCALES } from "@/lib/i18n/pdf";
import { RAW_CATALOGS } from "@/lib/i18n";
import { pdf as PDF_EN } from "@/lib/i18n/locales/docs/source/pdf";
import { encodePdfString } from "@/lib/pdf/writer";
import { CONSENT_TEXT, documentHash, renderInvoicePdf, renderQuotePdf, type InvoiceDocInput, type QuoteDocInput, type SignatureStamp } from "@/lib/pdf/quote-document";
import { renderCreditNotePdf, renderPackingSlipPdf, renderPurchaseOrderPdf, renderStatementPdf, renderSupplierBillPdf, type CreditNoteDocInput, type PackingSlipInput, type StatementDocInput } from "@/lib/pdf/billing-documents";
import { buildQuotePdf, fingerprintAcceptance } from "@/lib/pdf/documents";
import { renderDocumentPdf, type SignerStamp } from "@/lib/documents/render";
import { receiptLines, renderReceiptPdf } from "@/lib/pos/receipts";
import type { SaleDTO } from "@/lib/pos/sales";
import type { QuoteDTO } from "@/lib/money/quotes";

/* ─── fixtures ───────────────────────────────────────────────────────────── */

const BRAND = { brand_name: "Acme Studio", support_email: "help@acme.test", primary_color: "#2255aa" };

const JSON_ADDRESS = JSON.stringify({ line1: "12 Rue de Rivoli", city: "Paris", postal_code: "75001", country: "FR" });

const QUOTE: QuoteDocInput = {
  number: "Q-000042",
  status: "sent",
  currency: "EUR",
  items: [
    { description: "Website redesign — discovery, wireframes and (two) rounds of revisions", qty: 1, unit_minor: 250000, tax_rate_bp: 2000, tax_rate_id: "r1" },
    { description: "Hosting (12 months)", qty: 12, unit_minor: 2500, tax_rate_bp: 550 },
  ],
  subtotal_minor: 280000,
  tax_minor: 51650,
  total_minor: 331650,
  valid_until: "2026-12-01T00:00:00.000Z",
  terms_version: "v3",
  terms_text: "By accepting this quote you agree to the scope.\n\nWork begins once accepted.",
  notes: "Merci — Grüße from José.",
  contact_name: "Ada Lovelace",
  contact_email: "ada@example.com",
  created_at: "2026-11-01T10:00:00.000Z",
  sent_at: "2026-11-01T12:00:00.000Z",
  current_version: 2,
  tax_breakdown: [
    { name: "TVA", rate_bp: 2000, taxable_minor: 250000, tax_minor: 50000 },
    { name: "TVA réduite", rate_bp: 550, taxable_minor: 30000, tax_minor: 1650 },
  ],
  parties: {
    issuer_tax_label: "VAT ID",
    issuer_tax_number: "FR123",
    contact_tax_number: "FR999",
    contact_billing_address: JSON_ADDRESS,
    rate_labels: { r1: "TVA 20%" },
    legends: ["Reverse charge applies."],
  },
};

const STAMP: SignatureStamp = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  signature_text: "Ada L.",
  signed_at: "2026-11-02T14:05:09.000Z",
  ip: "203.0.113.9",
  user_agent: "Mozilla/5.0 TestBrowser",
  consent_terms_version: "v3",
  consent_terms_text: "By accepting this quote you agree to the scope.",
  document_hash: "ab".repeat(32),
};

const INVOICE: InvoiceDocInput = {
  number: "INV-0007",
  status: "partially_paid",
  currency: "EUR",
  items: QUOTE.items,
  subtotal_minor: 280000,
  tax_minor: 51650,
  total_minor: 331650,
  paid_minor: 100000,
  due_at: "2026-12-15T00:00:00.000Z",
  notes: "Thanks!",
  contact_name: "Ada Lovelace",
  contact_email: "ada@example.com",
  created_at: "2026-11-01T10:00:00.000Z",
  sent_at: "2026-11-01T12:00:00.000Z",
  paid_at: null,
  quote_number: "Q-000042",
  tax_breakdown: QUOTE.tax_breakdown,
  parties: { ...QUOTE.parties, contact_billing_address: "Hauptstraße 5\n10115 Berlin", place_of_supply: "DE" },
  terms_days: 30,
};

const PAID_INVOICE: InvoiceDocInput = { ...INVOICE, status: "paid", paid_minor: 331650, paid_at: "2026-11-20T09:00:00.000Z", terms_days: 0, tax_breakdown: undefined, parties: undefined };

const CREDIT_NOTE: CreditNoteDocInput = {
  number: "CN-0003",
  status: "issued",
  currency: "EUR",
  items: [{ description: "Refund for hosting", qty: 1, unit_minor: 2500, tax_rate_bp: 550 }],
  subtotal_minor: 2500,
  tax_minor: 138,
  total_minor: 2638,
  reason: "Service outage",
  invoice_number: "INV-0007",
  contact_name: "Ada Lovelace",
  contact_email: "ada@example.com",
  created_at: "2026-11-03T10:00:00.000Z",
  issued_at: "2026-11-03T11:00:00.000Z",
  parties: { contact_billing_address: JSON_ADDRESS },
};

const STATEMENT: StatementDocInput = {
  contact: { name: "Ada Lovelace", email: "ada@example.com", company: "Analytical Engines", tax_number: "FR999", billing_address: JSON_ADDRESS },
  from: "2026-10-01T00:00:00.000Z",
  to: "2026-11-30T00:00:00.000Z",
  entries: [
    { date: "2026-11-01T00:00:00.000Z", kind: "invoice", ref: "INV-0007", description: "Invoice INV-0007", currency: "EUR", amount_minor: 331650, running_minor: 331650 },
    { date: "2026-11-05T00:00:00.000Z", kind: "payment", ref: "PAY-1", description: "Payment (stripe) on PAY-1", currency: "EUR", amount_minor: -100000, running_minor: 231650 },
    { date: "2026-11-06T00:00:00.000Z", kind: "refund", ref: "PAY-1", description: "Refund on PAY-1", currency: "EUR", amount_minor: 5000, running_minor: 236650 },
    { date: "2026-11-07T00:00:00.000Z", kind: "credit_note", ref: "CN-0003", description: "Credit note CN-0003", currency: "EUR", amount_minor: -2638, running_minor: 234012 },
  ],
  balances: [{ currency: "EUR", opening_minor: 0, invoiced_minor: 331650, paid_minor: 100000, credited_minor: 2638, refunded_minor: 5000, closing_minor: 234012 }],
  generated_at: "2026-11-30T12:00:00.000Z",
};

const EMPTY_STATEMENT: StatementDocInput = { ...STATEMENT, entries: [], balances: [] };

const SLIP: PackingSlipInput = {
  order_number: "ORD-1001",
  created_at: "2026-11-04T08:00:00.000Z",
  customer_name: "Ada Lovelace",
  ship_to: ["12 Rue de Rivoli", "75001 Paris", "France"],
  carrier: "UPS",
  service: "Ground",
  tracking_number: "1Z999",
  items: [
    { description: "Widget", qty: 2 },
    { description: "Gadget", qty: 1 },
  ],
  notes: "Leave at the door",
};

const PO = {
  number: "PO-0001", status: "sent", currency: "EUR", items: QUOTE.items, subtotal_minor: 280000, tax_minor: 51650, total_minor: 331650,
  expected_at: "2026-12-01T00:00:00.000Z", notes: "Deliver to dock 2", supplier_name: "Parts GmbH", supplier_email: "sales@parts.test",
  created_at: "2026-11-01T10:00:00.000Z", sent_at: null, parties: { contact_billing_address: "Industriestraße 1\n80331 München" },
};

const BILL = {
  number: "BILL-0001", supplier_ref: "R-77", po_number: "PO-0001", status: "partially_paid", currency: "EUR", items: QUOTE.items,
  subtotal_minor: 280000, tax_minor: 51650, total_minor: 331650, paid_minor: 1000, issued_at: "2026-11-02T00:00:00.000Z",
  due_at: "2026-12-02T00:00:00.000Z", notes: null, supplier_name: "Parts GmbH", created_at: "2026-11-01T10:00:00.000Z", parties: {},
};

const DOC = {
  title: "Master services agreement",
  kind: "contract" as const,
  body_md: "# Agreement\n\nThis **agreement** is made between the parties.\n\n- One\n- Two\n\n| A | B |\n|---|---|\n| 1 | 2 |",
  created_at: "2026-11-01T10:00:00.000Z",
  sent_at: "2026-11-01T12:00:00.000Z",
  expires_at: "2026-12-01T00:00:00.000Z",
  completed_at: "2026-11-03T10:00:00.000Z",
  status: "sent",
  reference: "DOC-ABCDEF12",
};

const SIGNERS: SignerStamp[] = [
  { name: "Ada Lovelace", email: "ada@example.com", role: "Client", signature_text: "Ada", signed_at: "2026-11-02T10:00:00.000Z", ip: "203.0.113.9", user_agent: "UA/1", consent_text: null },
];

const SALE = {
  number: "R-0001", status: "completed", currency: "EUR", completed_at: "2026-11-05T15:30:00.000Z", created_at: "2026-11-05T15:29:00.000Z",
  items: [
    { name: "Latte", gross_minor: 900, qty: 2, unit_minor: 450, line_discount_minor: 0, note: null },
    { name: "Croissant", gross_minor: 300, qty: 1, unit_minor: 300, line_discount_minor: 50, note: "warm" },
  ],
  subtotal_minor: 1150, discount_minor: 150, discounts: { vouchers: [{ code: "HELLO" }], points: { points: 100 }, earned_points: 12 },
  tax_breakdown: [{ name: "TVA", rate_bp: 1000, tax_minor: 100 }], tax_minor: 100, tip_minor: 100, rounding_minor: -2, total_minor: 1198,
  payments: [{ method: "cash", tendered_minor: 2000, amount_minor: 1198 }], change_minor: 802, refunded_minor: 0,
} as unknown as SaleDTO;

const REGISTER = { name: "Front", receipt_header: "Hello", receipt_footer: "Bye" };

/** Every document, rendered with `locale` (undefined = option omitted). */
function renders(locale?: string | null): Record<string, Uint8Array> {
  const o = locale === undefined ? {} : { locale };
  return {
    quoteUnsigned: renderQuotePdf(QUOTE, null, BRAND, { ...o, timezone: "Europe/Berlin" }),
    quoteSigned: renderQuotePdf({ ...QUOTE, status: "accepted" }, STAMP, BRAND, { ...o, timezone: "Europe/Berlin" }),
    quoteRedacted: renderQuotePdf({ ...QUOTE, status: "accepted" }, STAMP, {} as typeof BRAND, { ...o, business: "Fallback Ltd", redactEvidence: true }),
    invoice: renderInvoicePdf(INVOICE, BRAND, o),
    invoicePaid: renderInvoicePdf(PAID_INVOICE, BRAND, o),
    creditNote: renderCreditNotePdf(CREDIT_NOTE, BRAND, o),
    statement: renderStatementPdf(STATEMENT, BRAND, o),
    statementEmpty: renderStatementPdf(EMPTY_STATEMENT, BRAND, o),
    purchaseOrder: renderPurchaseOrderPdf(PO, BRAND, o),
    supplierBill: renderSupplierBillPdf(BILL, BRAND, o),
    packingSlip: renderPackingSlipPdf(SLIP, BRAND, o),
    documentUnsigned: renderDocumentPdf(DOC, null, BRAND, o),
    documentSigned: renderDocumentPdf({ ...DOC, status: "signed" }, SIGNERS, BRAND, { ...o, documentHash: "cd".repeat(32), timezone: "Europe/London" }),
    documentRedacted: renderDocumentPdf({ ...DOC, status: "signed" }, SIGNERS, BRAND, { ...o, documentHash: "cd".repeat(32), redactEvidence: true }),
    receipt: renderReceiptPdf(receiptLines(SALE, { business: "Café Acme", register: REGISTER, staffName: "Sam", ...o }), "Receipt R-0001", o),
  };
}

/**
 * SHA-256 of each English render captured from the renderers BEFORE labels went
 * through the catalog. These must never change: accepted quotes are verified by
 * re-rendering and re-hashing. (The POS receipt is checked for en/undefined/ja
 * equality below instead, since its layout belongs to the POS module.)
 */
const ENGLISH_GOLDEN: Record<string, string> = {
  quoteUnsigned: "e659838006f27e142e84e8cf33e40c86f7b3a25eda646c883ac774bbfb7fa12c",
  quoteSigned: "4b86e4cbb1a47d2289739aa47a4311c266fc87f8ff4157f078d941c7301a9dcb",
  quoteRedacted: "93ec26b900597cb3b50555ff8c31fd809a68c952047a17a19b03446b9f70d96a",
  invoice: "bcffed6ed9d0a97796e1e1010ac6eb7d99cd2cb254ea8974eaf1823d0bf50292",
  invoicePaid: "6e3f12636e50a6a2af1ffa25cf435e3e31e848d0d3196f41085734a66a960e69",
  creditNote: "96384dfeb7bd2f9dd1a5406a8417b0c3342df6a33c3f22183d1947a12aa341f9",
  statement: "f78d6b65425fc8475d5e68bd9999ed907b97a5213dd08b38032009db10c0630a",
  statementEmpty: "7c1ac8238feb10c847e99dbebed8f7804b20cdaa16d87bd0d26eedcf7a847785",
  purchaseOrder: "4d82a767cbc6b6b29293bcfffb3b477f77d5f1d11130ca54d59c226a5c6e426a",
  supplierBill: "7f0652ae68e8d7e601b07c2af0ca64169e0ef5d07dd3f8f3db5f2a9719badca9",
  packingSlip: "60bc2c86e352d6a41f6d349e52ddb1b638efc5cea97c575303a3efbf4ca756c1",
  documentUnsigned: "888f1930fc10513ae8b4605686bd5c46ff4689bfe0ef7f254e1211bc3d192ed6",
  documentSigned: "ea05df299cd8863c89ae37d081a526b5fb3d2bda73008062e6974f8744d20af5",
  documentRedacted: "b087587ef373514a8a3fdbc9b6bb5ab5654ebeee567303a794dfbe44f4982c5c",
};

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
/** A drawn string in the content stream: `(...) Tj` with the writer's escaping. */
const drawn = (s: string) => `(${encodePdfString(s)}) Tj`;

/* ─── 1. English is byte-for-byte unchanged ─────────────────────────────── */

describe("English PDFs are byte-identical to the pre-localisation output", () => {
  const base = renders(undefined);

  it("matches the pinned SHA-256 of every English document", () => {
    for (const [name, hash] of Object.entries(ENGLISH_GOLDEN)) expect({ name, hash: documentHash(base[name]) }).toEqual({ name, hash });
  });

  it.each(["en", null, "ja", "zh", "ar", "hi", "xx-unknown"])("locale %s renders the same bytes as no locale", (locale) => {
    const r = renders(locale);
    for (const name of Object.keys(base)) expect({ name, same: Buffer.from(r[name]).equals(Buffer.from(base[name])) }).toEqual({ name, same: true });
  });

  it("English catalog strings equal the labels the renderers have always printed", () => {
    const pdfText = text(base.quoteSigned) + text(base.invoice) + text(base.statement) + text(base.packingSlip);
    for (const label of ["DESCRIPTION", "QTY", "UNIT", "TAX", "AMOUNT", "PREPARED FOR", "Valid until", "Signed by", "Signed at (UTC)", "ELECTRONICALLY ACCEPTED AND SIGNED", "Balance due", "Opening balance", "SHIP TO", "Page 1 of 1"]) {
      expect(pdfText).toContain(drawn(label));
    }
    expect(PDF_EN["pdf.common.colDescription"]).toBe("DESCRIPTION");
    expect(PDF_EN["pdf.sign.footer"]).toBe("Signed copy · fingerprint {hash}…");
  });
});

/* ─── 2. French and German render localised labels ──────────────────────── */

describe("localised PDFs", () => {
  const en = renders(undefined);
  const fr = renders("fr");
  const de = renders("de");

  it("every document differs from English in fr and de", () => {
    for (const name of Object.keys(en)) {
      if (name === "supplierBill") continue; // internal AP record: English only
      expect({ name, fr: Buffer.from(fr[name]).equals(Buffer.from(en[name])) }).toEqual({ name, fr: false });
      expect({ name, de: Buffer.from(de[name]).equals(Buffer.from(en[name])) }).toEqual({ name, de: false });
    }
  });

  it("French quote: labels, money, dates and the address in French order", () => {
    const pdf = text(fr.quoteSigned);
    for (const s of ["DEVIS", "PRÉPARÉ POUR", "Valable jusqu'au", "Statut", "accepté", "Révision", "DÉSIGNATION", "QTÉ", "MONTANT", "Sous-total", "Total", "Signé par", "Signé le (UTC)", "ACCEPTÉ ET SIGNÉ ÉLECTRONIQUEMENT", "Consentement", "1 nov. 2026", "2 500,00 EUR", "3 316,50 EUR", "TVA 20 % sur 2 500,00 EUR", "75001 Paris", "France", "N° TVA : FR999", "VAT ID : FR123"]) {
      expect(pdf).toContain(drawn(s));
    }
    expect(pdf).toMatch(/\(Page 1 sur \d+\) Tj/);
    expect(pdf).not.toContain(drawn("PREPARED FOR"));
    expect(pdf).not.toContain(drawn("DESCRIPTION"));
    // Metadata is localised too.
    expect(pdf).toContain(`/Title (${encodePdfString("Devis Q-000042")})`);
  });

  it("German invoice: labels, money, status and dates", () => {
    const pdf = text(de.invoice);
    for (const s of ["RECHNUNG", "RECHNUNG AN", "Fällig", "teilweise bezahlt", "Zahlungsziel", "30 Tage netto", "BESCHREIBUNG", "MENGE", "EINZELPREIS", "BETRAG", "Zwischensumme", "Gesamt", "Bezahlt", "Offener Betrag", "2.316,50 EUR", "01.11.2026", "Ort der Leistung: DE"]) {
      expect(pdf).toContain(drawn(s));
    }
    expect(pdf).toMatch(/\(Seite 1 von \d+\) Tj/);
    expect(pdf).not.toContain(drawn("Balance due"));
    // Plain-text billing addresses print exactly as stored.
    expect(pdf).toContain(drawn("Hauptstraße 5"));
  });

  it("German paid invoice and French credit note / statement / packing slip", () => {
    expect(text(de.invoicePaid)).toContain(drawn("Am 20.11.2026 vollständig bezahlt. Vielen Dank."));
    expect(text(de.invoicePaid)).toContain(drawn("Sofort fällig"));
    const cn = text(fr.creditNote);
    for (const s of ["AVOIR", "CRÉDITÉ À", "Sur la facture", "émis", "Total de l'avoir", "MOTIF"]) expect(cn).toContain(drawn(s));
    const st = text(fr.statement);
    for (const s of ["RELEVÉ DE COMPTE", "COMPTE EUR", "Solde d'ouverture", "Facture INV-0007", "Paiement (stripe) sur PAY-1", "Remboursement sur PAY-1", "Avoir CN-0003", "01/11/2026", "Montant dû"]) expect(st).toContain(drawn(s));
    expect(text(fr.statementEmpty)).toContain(drawn("Aucune facture, aucun paiement ni avoir sur cette période."));
    const slip = text(de.packingSlip);
    for (const s of ["LIEFERSCHEIN", "LIEFERADRESSE", "Artikel", "Menge", "RÜCKSENDUNGEN"]) expect(slip).toContain(drawn(s));
  });

  it("signed documents and receipts", () => {
    const doc = text(de.documentSigned);
    for (const s of ["VERTRAG", "UNTERSCHRIFTEN", "Signaturzertifikat", "ELEKTRONISCH UNTERZEICHNET", "unterzeichnet"]) expect(doc).toContain(drawn(s));
    expect(text(fr.documentRedacted)).toContain(drawn("IP et appareil enregistrés"));
    const lines = receiptLines(SALE, { business: "Café Acme", register: REGISTER, staffName: "Sam", locale: "fr" }).map((l) => `${l.left ?? ""}|${l.right ?? ""}`);
    expect(lines).toContain("Reçu R-0001|2026-11-05 15:30");
    expect(lines).toContain("Espèces|20,00 EUR");
    expect(lines).toContain("Merci !|");
    expect(lines).toContain("Remise (HELLO, 100 pts)|-1,00 EUR");
  });

  it("the e-signature consent text stays English (evidence snapshot) in every locale", () => {
    for (const r of [fr, de]) {
      // Wrapped over several lines; its first words are always on the first line.
      expect(text(r.quoteSigned)).toContain(`(${encodePdfString(CONSENT_TEXT.split(" ").slice(0, 4).join(" "))}`);
    }
  });

  it("long German labels in the signature block wrap inside the label column instead of overflowing", () => {
    // "Unterzeichnet am (Europe/Berlin)" is wider than the 110 pt label column at 8.5 pt.
    const pdf = text(de.quoteSigned);
    expect(pdf).not.toContain(drawn("Unterzeichnet am (Europe/Berlin)"));
    expect(pdf).toContain(drawn("Unterzeichnet am"));
    expect(pdf).toContain(drawn("(Europe/Berlin)"));
  });
});

/* ─── 3. Latin-1 labels survive WinAnsi encoding ────────────────────────── */

describe("WinAnsi encoding of localised labels", () => {
  it("é è ç ü ß map to their single WinAnsi bytes", () => {
    expect(encodePdfString("é è ç ü ß É Ü")).toBe("\xe9 \xe8 \xe7 \xfc \xdf \xc9 \xdc");
    // and the bytes land in the stream unchanged (no "?" substitution)
    const bytes = Buffer.from(renders("de").quoteUnsigned);
    expect(bytes.includes(Buffer.from([0x47, 0xfc, 0x6c, 0x74, 0x69, 0x67]))).toBe(true); // "Gültig"
    expect(text(renderQuotePdf({ ...QUOTE, notes: "Größe · Crème brûlée · Façade" }, null, BRAND, { locale: "fr" }))).toContain(drawn("Größe · Crème brûlée · Façade"));
  });

  it("every PDF label in every WinAnsi locale encodes without loss", () => {
    for (const locale of PDF_LOCALES) {
      const catalog = RAW_CATALOGS.docs[locale] as Record<string, string | undefined>;
      for (const [key, value] of Object.entries(catalog)) {
        if (!key.startsWith("pdf.") || value === undefined) continue;
        expect({ key, locale, lossless: [...value].every((ch) => ch === "?" || encodePdfString(ch) !== "?") }).toEqual({ key, locale, lossless: true });
      }
    }
  });

  it("es / pt / id translate every PDF key", () => {
    for (const locale of ["es", "fr", "de", "pt", "id"] as const) {
      const catalog = RAW_CATALOGS.docs[locale] as Record<string, string | undefined>;
      // Keys deliberately identical to English (e.g. "Total") still have to be present.
      const missing = Object.keys(PDF_EN).filter((k) => catalog[k] === undefined && k !== "pdf.common.taxIdValue");
      expect({ locale, missing }).toEqual({ locale, missing: [] });
    }
  });
});

/* ─── 4. Signed quotes re-render in the fingerprinted locale ────────────── */

describe("signed-quote locale is persisted and reused", () => {
  const QUOTE_DTO = { ...QUOTE, id: "q1", contact_id: "c1", tax_breakdown: QUOTE.tax_breakdown, updated_at: QUOTE.created_at, accepted_at: null, parties: undefined } as unknown as QuoteDTO;
  const ROW = { id: "a1", accepted_at: "2026-11-02T14:05:09.000Z", accepted_name: "Ada Lovelace", accepted_email: "ada@example.com", ip: "203.0.113.9", user_agent: "UA", consent_terms_version: "v3", consent_terms_text: "terms" };

  beforeEach(() => {
    db.updates = [];
    db.failDocLocaleUpdate = false;
    db.acceptance = { ...ROW, signature_text: null, document_hash: null, signed_document_hash: null, doc_locale: null };
  });

  it("fingerprints in the recipient's PDF locale and stores doc_locale; later re-renders ignore the contact's new language", async () => {
    db.recipientLocale = "fr";
    const stored = await fingerprintAcceptance("org", QUOTE_DTO, "a1", "Ada L.");
    expect(stored).not.toBeNull();
    const update = db.updates.find((u) => u.sql.includes("UPDATE quote_acceptances"));
    expect(update?.sql).toContain("doc_locale = $5");
    expect(update?.params).toEqual(["a1", "Ada L.", stored!.document_hash, stored!.signed_document_hash, "fr"]);

    // The contact switches to German afterwards: the accepted quote must still reproduce the stored bytes.
    db.recipientLocale = "de";
    db.acceptance = { ...ROW, signature_text: "Ada L.", document_hash: stored!.document_hash, signed_document_hash: stored!.signed_document_hash, doc_locale: "fr" };
    const rebuilt = await buildQuotePdf("org", { ...QUOTE_DTO, status: "accepted" });
    expect(rebuilt.signed).toBe(true);
    expect(rebuilt.hash).toBe(stored!.signed_document_hash);
    expect(text(rebuilt.bytes)).toContain(drawn("DEVIS"));
  });

  it("stores the effective locale (ja contact → en labels → doc_locale en)", async () => {
    db.recipientLocale = "en"; // recipientPdfLocale already applies the WinAnsi fallback
    await fingerprintAcceptance("org", QUOTE_DTO, "a1", null);
    expect(db.updates[0].params[4]).toBe("en");
  });

  it("acceptances without doc_locale (all earlier ones) re-render in English", async () => {
    db.recipientLocale = "fr";
    db.acceptance = { ...ROW, signature_text: "Ada", document_hash: "ab".repeat(32), signed_document_hash: null, doc_locale: null };
    const rebuilt = await buildQuotePdf("org", { ...QUOTE_DTO, status: "accepted" });
    expect(text(rebuilt.bytes)).toContain(drawn("QUOTE"));
    expect(text(rebuilt.bytes)).not.toContain(drawn("DEVIS"));
  });

  it("unaccepted quotes follow the recipient's language", async () => {
    db.recipientLocale = "de";
    db.acceptance = null;
    const built = await buildQuotePdf("org", QUOTE_DTO);
    expect(built.signed).toBe(false);
    expect(text(built.bytes)).toContain(drawn("ANGEBOT"));
  });

  it("before the doc_locale migration, falls back to an English fingerprint that a NULL re-render reproduces", async () => {
    db.recipientLocale = "fr";
    db.failDocLocaleUpdate = true;
    const stored = await fingerprintAcceptance("org", QUOTE_DTO, "a1", "Ada L.");
    expect(db.updates).toHaveLength(1);
    expect(db.updates[0].sql).not.toContain("doc_locale");
    db.acceptance = { ...ROW, signature_text: "Ada L.", document_hash: stored!.document_hash, signed_document_hash: stored!.signed_document_hash, doc_locale: null };
    const rebuilt = await buildQuotePdf("org", { ...QUOTE_DTO, status: "accepted" });
    expect(rebuilt.hash).toBe(stored!.signed_document_hash);
  });
});
