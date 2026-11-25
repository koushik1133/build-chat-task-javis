import { describe, expect, it, vi } from "vitest";
import { emailText, renderEmail, renderSms } from "@/lib/i18n/email";
import { LOCALES } from "@/lib/i18n";
import { donorTemplate } from "@/lib/fundraising/messages";
import { renderTemplate } from "@/lib/fundraising/pure";

vi.mock("@/lib/dsql", () => ({ query: async () => [], queryOne: async () => null, transaction: async () => undefined, withRetry: async (f: () => unknown) => f() }));

describe("reminders, class changes, waitlist offers and gift notices", () => {
  it("English is what these messages always said", () => {
    expect(renderEmail("classReminder", "en", { name: "Ana", class: "Yoga", when: "W" })).toMatchObject({ subject: "Reminder: Yoga on W", body: "Hi Ana,\n\nA reminder that Yoga starts W. See you there.\n" });
    expect(renderEmail("classCancelled", "en", { name: "Ana", class: "Yoga", when: "W", reasonLine: emailText("email.classCancelled.reasonLine", "en", { reason: "Ill" }), creditLine: emailText("email.classCancelled.creditLine", "en") })).toMatchObject({
      subject: "Cancelled: Yoga on W", body: "Hi Ana,\n\nYoga on W has been cancelled.\n\nReason: Ill\n\nYour session credit has been returned.\n",
    });
    expect(renderEmail("waitlistOffer", "en", { name: "Ana", class: "Yoga", when: "W", minutes: 30, url: "U" }).body).toBe("Hi Ana,\n\nA seat opened up in Yoga on W. Claim it within 30 minutes: U\n\nAfter that the seat goes to the next person on the waitlist.\n");
    expect(renderSms("jobReminder", "en", { title: "Boiler", number: "J-1", when: "W" })).toBe("Reminder: your visit for Boiler (job J-1) is scheduled for W.");
    const failed = donorTemplate("donationGiftFailed", "en", { date: "Wed Nov 25 2026" });
    const vars = { donor_name: "Ana", amount: "$5.00", org: "Acme" };
    expect(renderTemplate(failed.subject, vars)).toBe("We could not collect your gift to Acme");
    expect(renderTemplate(failed.body, vars)).toBe("Dear Ana,\n\nYour regular gift of $5.00 did not go through. We will try again on Wed Nov 25 2026.\n\nIf your card has changed, reply to this email and we will help.\n\nAcme");
    expect(renderTemplate(donorTemplate("donationGiftStopped", "en").body, vars)).toBe("Dear Ana,\n\nWe could not collect your regular gift of $5.00 after several tries, so it has stopped. You are welcome to set it up again at any time.\n\nThank you for your support,\nAcme");
    expect(renderTemplate(donorTemplate("donationPledgeReminder", "en", { date: "D" }).body, vars)).toBe("Dear Ana,\n\nThank you for your pledge. Your next instalment of $5.00 is due on D.\n\nIf you have already given, thank you, and please ignore this note.\n\nAcme");
  });

  it("every other language has its own words and fills every placeholder", () => {
    for (const l of LOCALES.filter((x) => x !== "en")) {
      for (const [tpl, vars] of [
        ["bookingReminder", { name: "Ana", label: "Cut", when: "W", from: "Acme" }],
        ["classReminder", { name: "Ana", class: "Yoga", when: "W" }],
        ["classCancelled", { name: "Ana", class: "Yoga", when: "W", reasonLine: "", creditLine: "" }],
        ["waitlistOffer", { name: "Ana", class: "Yoga", when: "W", minutes: 30, url: "U" }],
        ["jobReminder", { name: "Ana", title: "T", number: "N", when: "W" }],
      ] as const) {
        const m = renderEmail(tpl, l, vars);
        const en = renderEmail(tpl, "en", vars);
        expect(m.body).not.toBe(en.body);
        expect(`${m.subject}${m.body}`).not.toMatch(/\{[a-zA-Z]+\}/);
      }
      for (const tpl of ["donationGiftFailed", "donationGiftStopped", "donationPledgeReminder"] as const) {
        const t = donorTemplate(tpl, l, { date: "D" });
        expect(t.body).toContain("{{amount}}");
        expect(t.body).not.toBe(donorTemplate(tpl, "en", { date: "D" }).body);
      }
    }
  });
});
