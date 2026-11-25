import { describe, expect, it } from "vitest";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { getI18n } from "@/lib/i18n/public";
import { RAW_CATALOGS } from "@/lib/i18n";
import { email } from "@/lib/i18n/locales/docs/source/email";
import { emailDate, emailGreeting, emailMoney } from "@/lib/money/email-locale";
import { formatMoney } from "@/lib/money/items";

const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();

describe("money / portal / e-sign emails — English is byte-identical to the pre-catalog text", () => {
  const en = getI18n("en", { scope: "all" });

  it("quoteSent (with note + validity line)", () => {
    const from = "Acme Ltd";
    const url = "https://app.test/p/q/tok";
    const validUntil = "2026-12-31";
    const total = formatMoney(125_000, "USD");
    const legacy = {
      subject: `Quote Q-000042 from ${from}`,
      body:
        `Thanks for your time\n\n` +
        `${from} has sent you quote Q-000042 for ${total}.\n\n` +
        `Review and accept it here: ${url}\n\n` +
        `This quote is valid until ${new Date(validUntil).toDateString()}.\n`,
    };
    const mail = renderEmail("quoteSent", "en", {
      message: "Thanks for your time\n\n",
      from,
      number: "Q-000042",
      amount: emailMoney(en, 125_000, "USD"),
      url,
      validLine: emailText("email.quoteSent.validLine", "en", { date: emailDate(en, validUntil) }),
    });
    expect(mail).toEqual({ locale: "en", ...legacy });
    // Without the optional note and validity line.
    expect(renderEmail("quoteSent", "en", { message: "", from, number: "Q-1", amount: total, url, validLine: "" }).body).toBe(
      `${from} has sent you quote Q-1 for ${total}.\n\nReview and accept it here: ${url}\n\n`
    );
  });

  it("quoteOtp and documentOtp keep the purpose verb", () => {
    expect(renderEmail("quoteOtp", "en", { action: emailText("email.quoteOtp.actionDecline", "en"), number: "Q-7", from: "Acme", code: "042137" })).toEqual({
      locale: "en",
      subject: "Your verification code for quote Q-7",
      body: "Your one-time code to decline quote Q-7 from Acme is: 042137\n\nIt expires in 10 minutes. If you did not request this, ignore this email.",
    });
    expect(renderEmail("documentOtp", "en", { action: emailText("email.documentOtp.actionSign", "en"), title: "NDA", from: "Acme", code: "000001" }).body).toBe(
      `Your one-time code to sign "NDA" from Acme is: 000001\n\nIt expires in 10 minutes. If you did not request this, ignore this email.`
    );
  });

  it("paymentReminder (greeting, plural day counts, overdue subject)", () => {
    const due = new Date("2026-11-01T00:00:00Z");
    const amount = formatMoney(9_900, "EUR");
    const body = (greeting: string, when: string) =>
      `${greeting}\n\nInvoice INV-9 for ${amount} ${when} (${due.toDateString()}).\n\nView and pay it here: https://x/i\n\nIf you have already paid, thank you — please ignore this message.\n\nAcme`;
    const render = (name: string | null, when: string) =>
      renderEmail("paymentReminder", "en", { greeting: emailGreeting("en", name), number: "INV-9", amount: emailMoney(en, 9_900, "EUR"), when, date: emailDate(en, due), url: "https://x/i", from: "Acme" });
    expect(render("Ana", en.tn("email.paymentReminder.dueAgo", 1)).body).toBe(body("Hello Ana,", "was due 1 day ago"));
    expect(render(null, en.tn("email.paymentReminder.dueAgo", 5)).body).toBe(body("Hello,", "was due 5 days ago"));
    expect(render(null, en.tn("email.paymentReminder.dueIn", 0)).body).toBe(body("Hello,", "is due in 0 days"));
    expect(render(null, emailText("email.paymentReminder.dueToday", "en")).body).toBe(body("Hello,", "is due today"));
    expect(render(null, "").subject).toBe("Reminder: invoice INV-9 from Acme");
    expect(emailText("email.paymentReminder.subjectOverdue", "en", { number: "INV-9", from: "Acme" })).toBe("Overdue: invoice INV-9 from Acme");
  });

  it("membership wrapper + optional sentences", () => {
    const message = renderEmail("membershipTrialEnding", "en", {
      plan: "Gold",
      date: "Wed Nov 11 2026",
      chargeLine: "",
      addMethodLine: emailText("email.membershipTrialEnding.addMethodLine", "en"),
    }).body;
    // Legacy: `Your free trial ends on ${date}. ${plan ? … : ""}${payment_ref ? "" : " Add …"} You can cancel any time before then.`
    expect(message).toBe("Your free trial ends on Wed Nov 11 2026.  Add a payment method in your customer portal to continue without interruption. You can cancel any time before then.");
    expect(emailText("email.membership.wrap", "en", { greeting: emailGreeting("en", null), message: "Body", from: "Acme" })).toBe("Hello,\n\nBody\n\nAcme");
    expect(renderEmail("membershipWelcome", "en", { title: emailText("email.membershipWelcome.planFallback", "en"), plan: "", nextLine: "" })).toEqual({
      locale: "en",
      subject: "Welcome to your membership",
      body: "Your payment was received and your  membership is active.",
    });
  });
});

describe("localized renders", () => {
  it("fr: invoiceSent with a localized amount and date", () => {
    const fr = getI18n("fr", { scope: "all" });
    const mail = renderEmail("invoiceSent", "fr", {
      message: "",
      from: "Acme",
      number: "INV-3",
      amount: emailMoney(fr, 123_456, "EUR"),
      url: "https://x/i",
      dueLine: emailText("email.invoiceSent.dueLine", "fr", { date: emailDate(fr, "2026-11-11T12:00:00Z") }),
    });
    expect(mail.locale).toBe("fr");
    expect(mail.subject).toBe("Facture INV-3 de Acme");
    expect(mail.body).toContain("Acme vous a envoyé la facture INV-3 d'un montant de 1");
    expect(mail.body).toContain("234,56");
    expect(mail.body).toContain("€");
    expect(mail.body).toContain("Consultez-la et réglez-la ici : https://x/i");
    expect(mail.body).toMatch(/Échéance : 11 novembre 2026\.\n$/);
    expect(fr.tn("email.paymentReminder.dueAgo", 3)).toBe("était due il y a 3 jours");
  });

  it("fr: portal magic link", () => {
    const mail = renderEmail("portalMagicLink", "fr", { org: "Acme", name: "Chloé", url: "https://x/p/c/tok" });
    expect(mail.subject).toBe("Votre lien vers l'espace client Acme");
    expect(mail.body.startsWith("Bonjour Chloé,\n\n")).toBe(true);
    expect(mail.body).toContain("\nhttps://x/p/c/tok\n");
  });

  it("ar: quoteSent and gift card", () => {
    const ar = getI18n("ar", { scope: "all" });
    const quote = renderEmail("quoteSent", "ar", { message: "", from: "أكمي", number: "Q-5", amount: emailMoney(ar, 5_000, "AED"), url: "https://x/q", validLine: "" });
    expect(quote.subject).toBe("عرض السعر Q-5 من أكمي");
    expect(quote.body).toContain("أرسل إليك أكمي عرض السعر Q-5");
    expect(quote.body).toContain("https://x/q");
    expect(quote.body).not.toContain("{");
    const gift = renderEmail("giftCard", "ar", { amount: "50", messageLine: emailText("email.giftCard.messageLine", "ar", { message: "مبروك" }), code: "ABCD-EFGH" });
    expect(gift.subject).toBe("بطاقة الهدايا الخاصة بك (50)");
    expect(gift.body).toContain("\"مبروك\"\n\nرمزك: ABCD-EFGH");
  });

  it("every translation keeps the English placeholders", () => {
    const enMap = email as Record<string, string>;
    for (const [locale, catalog] of Object.entries(RAW_CATALOGS.docs)) {
      for (const [key, value] of Object.entries(catalog as Record<string, string>)) {
        if (!(key in enMap) || locale === "en") continue;
        expect(placeholders(value), `${locale} ${key}`).toEqual(placeholders(enMap[key]));
      }
    }
  });
});
