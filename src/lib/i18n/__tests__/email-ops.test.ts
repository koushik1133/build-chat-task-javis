import { describe, expect, it } from "vitest";
import { emailText, renderEmail, renderSms } from "@/lib/i18n/email";
import { RAW_CATALOGS } from "@/lib/i18n";
import { notify } from "@/lib/i18n/locales/docs/source/notify";

const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

const confirmedVars = {
  label: "Consultation",
  when: "Thu, Nov 12, 2:30 PM UTC",
  name: "Ana",
  duration: 30,
  cancelUrl: "https://app.test/book/cancel/tok",
};

describe("operational emails (notify fragment)", () => {
  it("renders bookingConfirmed in English exactly as before centralisation", () => {
    const { subject, body, locale } = renderEmail("bookingConfirmed", "en", confirmedVars);
    expect(locale).toBe("en");
    expect(subject).toBe("Confirmed: Consultation on Thu, Nov 12, 2:30 PM UTC");
    expect(body).toBe(
      "Hi Ana,\n\nYour Consultation is confirmed for Thu, Nov 12, 2:30 PM UTC (30 min).\n\nNeed to cancel? https://app.test/book/cancel/tok\n"
    );
  });

  it("renders bookingConfirmed in French with vars interpolated", () => {
    const { subject, body } = renderEmail("bookingConfirmed", "fr", { ...confirmedVars, label: emailText("email.bookingConfirmed.defaultLabel", "fr") });
    expect(subject).toBe("Confirmé : rendez-vous le Thu, Nov 12, 2:30 PM UTC");
    expect(body).toContain("Bonjour Ana,");
    expect(body).toContain("Votre rendez-vous est confirmé pour le Thu, Nov 12, 2:30 PM UTC (30 min).");
    expect(body).toContain("https://app.test/book/cancel/tok");
    expect(body).not.toMatch(/\{\w+\}/);
  });

  it("renders bookingConfirmed in Arabic with vars interpolated", () => {
    const { subject, body, locale } = renderEmail("bookingConfirmed", "ar", confirmedVars);
    expect(locale).toBe("ar");
    expect(subject).toBe("تم التأكيد: Consultation في Thu, Nov 12, 2:30 PM UTC");
    expect(body.startsWith("مرحبًا Ana،")).toBe(true);
    expect(body).toContain("(30 دقيقة)");
    expect(body).toContain("https://app.test/book/cancel/tok");
    expect(body).not.toMatch(/\{\w+\}/);
  });

  it("unknown locales fall back to English", () => {
    expect(renderEmail("bookingConfirmed", "xx", confirmedVars).subject).toBe("Confirmed: Consultation on Thu, Nov 12, 2:30 PM UTC");
  });

  it("keeps English optional lines byte-identical (cancellation reason, order delivery, shipment carrier)", () => {
    const reason = emailText("email.bookingCancelled.reasonLine", "en", { reason: "Sick" });
    expect(renderEmail("bookingCancelled", "en", { name: "Ana", when: "W", reasonLine: reason }).body).toBe(
      "Hi Ana,\n\nYour appointment on W has been cancelled.\n\nReason: Sick\n"
    );
    expect(renderEmail("bookingCancelled", "en", { name: "Ana", when: "W", reasonLine: "" }).body).toBe("Hi Ana,\n\nYour appointment on W has been cancelled.\n");

    const order = renderEmail("orderConfirmed", "en", {
      number: "ORD-1",
      shop: "Acme",
      name: "Ana",
      total: "$10.00",
      items: "  1 × Mug — $10.00",
      delivery: emailText("email.orderConfirmed.collection", "en"),
      url: "https://t",
    });
    expect(order.subject).toBe("Order ORD-1 confirmed — Acme");
    expect(order.body).toBe(
      "Hi Ana,\n\nThanks for your order. We have received your payment of $10.00.\n\n  1 × Mug — $10.00\n\nCollection: we will let you know when it is ready to pick up.\n\nTrack your order: https://t\n\nAcme"
    );

    const tracking = emailText("email.shipmentShipped.tracking", "en", { trackingNumber: "1Z" });
    const carrierLine = emailText("email.shipmentShipped.carrierLine", "en", { carrier: "UPS", tracking });
    expect(renderEmail("shipmentShipped", "en", { number: "ORD-1", shop: "Acme", name: "Ana", url: "https://t", carrierLine }).body).toBe(
      "Hi Ana,\n\nGood news: your order is on its way with UPS (tracking 1Z).\n\nTrack your package: https://t\n\nAcme"
    );
  });

  it("survey SMS keeps the STOP keyword in every locale", () => {
    expect(renderSms("surveyInvite", "en", { org: "Acme", url: "https://s" })).toBe("Acme: how did we do? https://s Reply STOP to opt out.");
    for (const l of ["es", "fr", "de", "ar", "ja"] as const) expect(renderSms("surveyInvite", l, { org: "Acme", url: "https://s" })).toContain("STOP");
  });

  it("every translation keeps the English placeholders", () => {
    const en = notify as Record<string, string>;
    for (const [locale, catalog] of Object.entries(RAW_CATALOGS.docs)) {
      for (const [key, value] of Object.entries(catalog as Record<string, string>)) {
        if (!(key in en)) continue;
        expect(placeholders(value), `${locale} ${key}`).toEqual(placeholders(en[key]));
      }
    }
  });
});
