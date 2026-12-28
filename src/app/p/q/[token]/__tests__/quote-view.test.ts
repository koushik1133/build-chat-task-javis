import { describe, expect, it } from "vitest";
import { getI18n } from "@/lib/i18n/public";
import { CODE_NOT_SENT } from "@/lib/money/acceptance";
import { buildQuoteView, docErrorMessage, docStatusLabel, PublicApiError, type PublicQuoteData } from "@/lib/billing/doc-view";
import { documents } from "@/lib/i18n/locales/public/source/documents";
import { documentsFr } from "@/lib/i18n/locales/public/documents/fr";
import { documentsAr } from "@/lib/i18n/locales/public/documents/ar";

const quote: PublicQuoteData = {
  number: "Q-1001",
  status: "viewed",
  business: "Acme Studio",
  currency: "EUR",
  items: [
    { description: "Design sprint", qty: 2, unit_minor: 50_000, tax_rate_bp: 2000 },
    { description: "Hosting", qty: 1, unit_minor: 2_875, tax_rate_bp: 0, tax_rate_id: "rate_1" },
  ],
  subtotal_minor: 102_875,
  tax_minor: 20_575,
  total_minor: 123_450,
  valid_until: "2026-12-31",
  terms_version: "v2",
  terms_text: "Net 30.",
  notes: null,
  contact_name: "Camille Martin",
  accepted_at: null,
  expired: false,
};

describe("buildQuoteView", () => {
  it("renders French strings and French number/date formatting for fr", () => {
    const view = buildQuoteView(quote, getI18n("fr"));
    expect(view.dir).toBe("ltr");
    expect(view.lang).toBe("fr-FR");
    expect(view.title).toBe("Devis Q-1001");
    expect(view.statusLabel).toBe("Consulté");
    expect(view.meta).toEqual(["Préparé pour Camille Martin", expect.stringMatching(/^Valable jusqu’au 31 déc\. 2026$/)]);
    expect(view.downloadLabel).toBe("Télécharger le PDF");
    expect(view.termsTitle).toBe("Conditions (v2)");
    expect(view.state).toBe("open");
    expect(view.labels.accept).toBe("Accepter le devis");
    expect(view.labels.cancel).toBe("Annuler");
    expect(view.labels.agree).toContain("(v2)");

    expect(view.table.headers).toEqual({ description: "Désignation", qty: "Qté", unit: "Prix unitaire", tax: "TVA", amount: "Montant" });
    expect(view.table.rows[0].tax).toMatch(/^20,00\s%$/);
    expect(view.table.rows[1].tax).toBe("voir ci-dessous");
    expect(view.table.totals.map((r) => r.label)).toEqual(["Sous-total", "Taxes", "Total"]);
    // fr-FR groups with a narrow no-break space and uses a decimal comma: 1 234,50 €
    expect(view.totalFormatted).toMatch(/^1\s234,50\s€$/);
    expect(view.table.totals[2]).toMatchObject({ strong: true, value: view.totalFormatted });
    expect(view.labels.readyText).toBe(`Total ${view.totalFormatted}. Nous vérifierons votre adresse e-mail avant d’enregistrer votre acceptation.`);
  });

  it("renders Arabic strings with rtl direction for ar", () => {
    const i18n = getI18n("ar");
    expect(i18n.dir).toBe("rtl");
    const view = buildQuoteView(quote, i18n);
    expect(view.dir).toBe("rtl");
    expect(view.title).toBe("عرض السعر Q-1001");
    expect(view.statusLabel).toBe("تمت المشاهدة");
    expect(view.meta[0]).toBe("مُعدّ لـ Camille Martin");
    expect(view.table.headers.description).toBe("الوصف");
    expect(view.table.totals.map((r) => r.label)).toEqual(["المجموع الفرعي", "الضريبة", "الإجمالي"]);
    expect(view.labels.accept).toBe("قبول عرض السعر");
    expect(view.labels.signAndAccept).toBe("التوقيع والقبول");
    // ar-AE keeps Western digits so amounts stay unambiguous.
    expect(view.totalFormatted).toMatch(/1,234\.50/);
  });

  it("reflects accepted / declined / closed states", () => {
    const fr = getI18n("fr");
    const accepted = buildQuoteView({ ...quote, status: "accepted", accepted_at: "2026-11-02T10:00:00Z" }, fr);
    expect(accepted.state).toBe("accepted");
    expect(accepted.outcome?.title).toBe("Devis accepté");
    expect(accepted.outcome?.text).toMatch(/^Accepté le 2 nov\. 2026\. Acme Studio vous enverra une facture\./);
    expect(accepted.downloadLabel).toBe("Télécharger le PDF signé");

    expect(buildQuoteView(quote, fr, "declined").outcome?.title).toBe("Devis refusé");

    const expired = buildQuoteView({ ...quote, expired: true }, getI18n("ar"));
    expect(expired.state).toBe("closed");
    expect(expired.statusLabel).toBe("منتهي الصلاحية");
    expect(expired.outcome?.text).toContain("Acme Studio");
  });

  it("renders German for a German contact", () => {
    const view = buildQuoteView(quote, getI18n("de"));
    expect(view.lang).toBe("de-DE");
    expect(view.title).toBe("Angebot Q-1001");
    expect(view.table.totals[0].label).toBe("Zwischensumme");
  });
});

describe("doc helpers", () => {
  it("humanizes unknown statuses", () => {
    const { t } = getI18n("fr");
    expect(docStatusLabel("partially_paid", t)).toBe("Partiellement payé");
    expect(docStatusLabel("on_hold", t)).toBe("On hold");
  });

  it("translates known API errors and keeps unknown server details", () => {
    const { t } = getI18n("fr");
    expect(docErrorMessage(new PublicApiError("bad_request", "Incorrect verification code"), t, "public.quote.acceptError")).toBe("Code de vérification incorrect.");
    expect(docErrorMessage(new PublicApiError("bad_request", CODE_NOT_SENT), t, "public.quote.acceptError")).toMatch(/^Nous n’avons pas pu vous envoyer le code/);
    expect(docErrorMessage(new PublicApiError("rate_limited", null), t, "public.quote.acceptError")).toBe("Trop de tentatives. Patientez un instant puis réessayez.");
    expect(docErrorMessage(new PublicApiError("internal_error", null), t, "public.quote.acceptError")).toBe("Impossible d’accepter le devis.");
    expect(docErrorMessage(new PublicApiError("bad_request", "Something specific"), t, "public.quote.acceptError")).toBe("Something specific");
    expect(docErrorMessage(new TypeError("Failed to fetch"), t, "public.quote.acceptError")).toBe("Erreur réseau. Vérifiez votre connexion et réessayez.");
  });
});

describe("documents fragment translations", () => {
  const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  const enKeys = new Set(Object.keys(documents));
  const base = (k: string) => k.replace(/\.(zero|one|two|few|many|other)$/, ".other");

  it.each([
    ["fr", documentsFr],
    ["ar", documentsAr],
  ])("%s covers every key, adds none, and keeps placeholders", (_l, catalog) => {
    const cat = catalog as Record<string, string>;
    for (const key of enKeys) expect(cat[key], key).toBeTruthy();
    for (const [key, value] of Object.entries(cat)) {
      const enKey = enKeys.has(key) ? key : base(key);
      expect(enKeys.has(enKey), key).toBe(true);
      const en = (documents as Record<string, string>)[enKey];
      // Arabic singular/dual forms may spell the number out ("مقعد واحد").
      if (/\.(one|two)$/.test(key) && !value.includes("{count}")) continue;
      expect(placeholders(value), key).toEqual(placeholders(en));
    }
  });
});
