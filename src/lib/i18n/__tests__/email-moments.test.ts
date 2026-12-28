import { describe, expect, it, vi } from "vitest";
import { emailText, renderEmail } from "@/lib/i18n/email";
import { LOCALES, RAW_CATALOGS } from "@/lib/i18n";
import { getI18n } from "@/lib/i18n/public";
import { ticketCountLine, ticketMail, ticketMoney, ticketWhen, ticketWhere } from "@/lib/ticketing/messages";
import { eventLocationText, formatEventWhen, type EventDTO } from "@/lib/ticketing/pure";
import { DEFAULT_THANK_YOU, renderTemplate } from "@/lib/fundraising/pure";
import { donorTemplate, giftInterval, localiseThankYou, tributeText } from "@/lib/fundraising/messages";
import { renderCandidateEmail } from "@/lib/recruiting/emails";

vi.mock("@/lib/dsql", () => ({ query: async () => [], queryOne: async () => null, transaction: async () => undefined, withRetry: async (f: () => unknown) => f() }));

/** English must stay byte-for-byte what the modules sent before their strings moved to the catalog. */
const event = { title: "Launch Night", starts_at: "2030-05-04T18:00:00Z", ends_at: "2030-05-04T21:00:00Z", timezone: "Europe/London", location_kind: "hybrid", venue_name: "Hall A", venue_address: "1 High St", refund_policy: "None." } as EventDTO;
const when = formatEventWhen(event);
const where = "Hall A, 1 High St + online";
const en = getI18n("en", { scope: "all" });

describe("ticket emails", () => {
  it("buyer email in English is unchanged", () => {
    const m = ticketMail(en, "ticketsBuyer", {
      name: "Ana", event: event.title, when: ticketWhen(en, event), where: ticketWhere(en, event),
      countLine: ticketCountLine(en, 2, { number: "ORD-1", amount: ticketMoney(en, 2000, "USD") }),
      lines: "  AAAA · GA · Ana\n  BBBB · GA · Ben", url: "https://x.test/tickets/t",
      policyLine: emailText("email.ticketsBuyer.policyLine", "en", { policy: "None." }), from: "Acme",
    });
    expect(m.subject).toBe("Your tickets for Launch Night");
    expect(m.body).toBe(
      `Hi Ana,\n\nYou're going to Launch Night.\n\nWhen: ${when}\nWhere: ${where}\n\n2 tickets (order ORD-1, ${ticketMoney(en, 2000, "USD")}):\n  AAAA · GA · Ana\n  BBBB · GA · Ben\n\nView, download or transfer your tickets: https://x.test/tickets/t\n\nRefund policy: None.\n\nAcme`
    );
    expect(ticketCountLine(en, 1, { number: "ORD-1", amount: "$1" })).toBe("1 ticket (order ORD-1, $1)");
    expect(eventLocationText(event)).toBe(where);
    expect(eventLocationText({ ...event, venue_name: null, venue_address: null })).toBe("Online + in person");
  });

  it("holder, transfer, resend, cancel, reminder and late refund emails in English are unchanged", () => {
    expect(ticketMail(en, "ticketHolder", { name: "Ben", buyer: "Ana", event: "E", when: "W", where: "P", links: "  GA: u", from: "F" })).toMatchObject({
      subject: "Your ticket for E", body: "Hi Ben,\n\nAna got you a ticket for E.\n\nWhen: W\nWhere: P\n\n  GA: u\n\nShow the QR code at the door.\n\nF",
    });
    expect(ticketMail(en, "ticketTransfer", { name: "Ben", sender: "Ana", type: "ticket", event: "E", when: "W", where: "P", url: "u", from: "F" })).toMatchObject({
      subject: "Ana sent you a ticket for E", body: "Hi Ben,\n\nAna transferred their ticket for E to you.\n\nWhen: W\nWhere: P\n\nYour ticket: u\n\nF",
    });
    expect(ticketMail(en, "ticketTransferred", { name: "Ana", type: "ticket", event: "E", recipient: "Ben", from: "F" }).body).toBe("Hi Ana,\n\nYour ticket for E now belongs to Ben. The old QR code no longer works.\n\nIf you did not do this, contact F right away.");
    expect(ticketMail(en, "ticketResend", { name: "Ana", event: "E", when: "W", url: "u" }).body).toBe("Hi Ana,\n\nHere is your ticket for E (W):\n\nu\n\nShow the QR code at the door.");
    expect(ticketMail(en, "ticketCancelled", { name: "Ana", event: "E", when: "W", reasonLine: emailText("email.ticketCancelled.reasonLine", "en", { reason: "Rain" }), totalLine: emailText("email.ticketCancelled.totalLine", "en", { amount: "$5.00" }), from: "F" }).body).toBe(
      "Hi Ana,\n\nWe're sorry: E (W) has been cancelled.\n\nReason: Rain\n\nIf you paid for your ticket, the full amount is being refunded to your original payment method ($5.00 refunded across all orders). Your ticket no longer works at the door.\n\nF"
    );
    expect(ticketMail(en, "ticketReminder", { name: "Ana", event: "E", when: "W", where: "P", mapLine: emailText("email.ticketReminder.mapLine", "en", { url: "m" }), onlineLine: emailText("email.ticketReminder.onlineLine", "en"), from: "F" }).body).toBe(
      "Hi Ana,\n\nA reminder that E starts soon.\n\nWhen: W\nWhere: P\nMap: m\n\nHave your ticket QR code ready at the door (open the link from your ticket email). The online join link is on your ticket page.\n\nF"
    );
    expect(ticketMail(en, "ticketLateRefund", { name: "Ana", event: emailText("email.ticketLateRefund.eventFallback", "en"), number: "O1" })).toMatchObject({
      subject: "Your payment for your tickets was refunded",
      body: "Hi Ana,\n\nYour payment arrived after your reservation had expired and the tickets were no longer available, so we refunded it in full to your original payment method.\n\nOrder O1",
    });
    expect(emailText("email.ticketUpdate.wrap", "en", { name: "Ana", message: "Doors at 7.", from: "F", event: "E" })).toBe("Hi Ana,\n\nDoors at 7.\n\n— F\n(You are receiving this because you hold a ticket for E.)");
  });

  it("other languages use their own words, dates and money", () => {
    const de = getI18n("de", { scope: "all" });
    const m = ticketMail(de, "ticketsBuyer", { name: "Ana", event: "E", when: ticketWhen(de, event), where: ticketWhere(de, event), countLine: ticketCountLine(de, 2, { number: "O", amount: ticketMoney(de, 2000, "EUR") }), lines: "", url: "u", policyLine: "", from: "F" });
    expect(m.body).toContain("2 Tickets (Bestellung O, 20,00");
    expect(m.body).toContain("Hall A, 1 High St + online");
    expect(ticketWhen(de, event)).not.toBe(when);
  });
});

describe("donation emails", () => {
  it("built-in English templates are unchanged", () => {
    expect(donorTemplate("donationThanks", "en")).toEqual(DEFAULT_THANK_YOU.one_time);
    expect(donorTemplate("donationRecurring", "en")).toEqual(DEFAULT_THANK_YOU.recurring);
    expect(donorTemplate("donationTribute", "en")).toEqual(DEFAULT_THANK_YOU.tribute);
    const annual = donorTemplate("donationReceiptAnnual", "en", { year: 2026, number: "RCPT-1" });
    expect(annual.subject).toBe("Your 2026 giving summary from {{org}}");
    expect(annual.body).toBe("Dear {{donor_name}},\n\nThank you for your support in 2026. Your consolidated receipt for {{amount}} is ready.\n\nReceipt RCPT-1: {{receipt_url}}\n\nWith thanks,\n{{org}}");
    expect(donorTemplate("donationReceiptReissue", "en", { year: 1, number: "N" }).body).toBe("Dear {{donor_name}},\n\nWe have issued a corrected receipt for your gift. Please use it in place of the earlier one.\n\nReceipt N: {{receipt_url}}\n\nWith thanks,\n{{org}}");
    expect(donorTemplate("donationReceiptResend", "en", { year: 1, number: "N" })).toEqual({ subject: "Your donation receipt from {{org}}", body: "Dear {{donor_name}},\n\nHere is your donation receipt.\n\nReceipt N: {{receipt_url}}\n\nWith thanks,\n{{org}}" });
    expect([giftInterval("month", "en"), giftInterval("year", "en"), giftInterval(null, "en"), tributeText("memory", " Ada ", "en"), emailText("email.donation.receiptLine", "en", { number: "N", url: "u" })]).toEqual(["month", "year", "", "in memory of Ada", "Your receipt N: u"]);
  });

  it("every locale renders with no placeholder left over", () => {
    for (const l of LOCALES) {
      for (const t of ["donationThanks", "donationRecurring", "donationTribute"] as const) {
        const tpl = donorTemplate(t, l);
        const vars = { donor_name: "D", amount: "A", campaign: "C", org: "O", receipt_line: "R", receipt_url: "U", manage_url: "M", interval: "I", tribute_phrase: "T", tribute_message: "TM" };
        expect(renderTemplate(tpl.subject + tpl.body, vars), `${l} ${t}`).not.toMatch(/[{}]/);
      }
    }
  });

  it("text an organisation wrote is sent as written", () => {
    const own = { subject: "Thanks {{donor_name}}!", body: "From all of us." };
    expect(localiseThankYou("one_time", own, "fr")).toEqual({ tpl: own, locale: "en" });
    expect(localiseThankYou("one_time", DEFAULT_THANK_YOU.one_time, "fr").tpl.subject).toMatch(/^Merci/);
  });
});

describe("course and application emails", () => {
  it("course emails in English are unchanged", () => {
    expect(renderEmail("courseEnrolled", "en", { course: "C", url: "u" })).toMatchObject({ subject: "You're enrolled: C", body: "You now have access to \"C\". Start learning here:\nu" });
    expect(en.tn("email.courseUnlocked.title", 1, { course: "C" })).toBe("New lesson unlocked in C");
    expect(en.tn("email.courseUnlocked.title", 3, { course: "C" })).toBe("New lessons unlocked in C");
    expect(renderEmail("courseGraded", "en", { lesson: "L", verdict: emailText("email.courseGraded.revision", "en", { lesson: "L", course: "C" }), feedbackLine: emailText("email.courseGraded.feedbackLine", "en", { feedback: "More" }), url: "u" }).body).toBe("Your assignment \"L\" in \"C\" needs another look.\n\nFeedback:\nMore\n\nOpen the course:\nu");
    expect(renderEmail("courseCompleted", "en", { course: "C", verifyLine: emailText("email.courseCompleted.verifyLine", "en", { url: "v" }), url: "u" })).toMatchObject({
      subject: "Congratulations — you completed C", body: "You have completed \"C\".\n\nYour certificate can be verified at:\nv\n\nDownload it from your course page:\nu",
    });
  });

  it("application emails in English are unchanged and localised otherwise", () => {
    const v = { name: "Ada Lovelace", job: "Engineer", org: "Acme" };
    expect(renderCandidateEmail("application_received", v)).toEqual({ subject: "We received your application — Engineer", body: "Hi Ada,\n\nThanks for applying for Engineer at Acme. Our team will review your application and get back to you.\n\n— Acme" });
    expect(renderCandidateEmail("interview_invite", { ...v, slots: ["Mon", "Tue"], message: " See you " }).body).toBe("Hi Ada,\n\nWe'd like to invite you to interview for Engineer at Acme.\n\nWe can offer these times:\n• Mon\n• Tue\n\nReply to this email with the one that works best.\n\nSee you\n\n— Acme");
    expect(renderCandidateEmail("interview_invite", { ...v, name: " " }).body).toContain("Hi there,");
    expect(renderCandidateEmail("rejection", v).body).toContain("we won't be moving forward with your application this time.\n\nWe wish you every success.");
    expect(renderCandidateEmail("application_received", v, "ja").subject).toBe("ご応募を受け付けました — Engineer");
  });

  it("class emails in English are unchanged for an ordinary booking", () => {
    expect(renderEmail("classBooked", "en", { name: "Ana", class: "Yoga", when: "Fri", creditLine: emailText("email.classBooked.creditUsed", "en"), url: "u" })).toMatchObject({ subject: "You're booked: Yoga on Fri", body: "Hi Ana,\n\nYour seat in Yoga on Fri is confirmed.\n\nOne session credit was used.\n\nCan't make it? u\n" });
  });

  it("all ten locales carry every new key", () => {
    const keys = Object.keys(RAW_CATALOGS.docs.en).filter((k) => /^email\.(ticket|tickets|donation|course|candidate|class)/.test(k));
    expect(keys.length).toBeGreaterThan(60);
    for (const l of LOCALES) for (const k of keys) if (l !== "en") expect((RAW_CATALOGS.docs[l] as Record<string, string | undefined>)[k] ?? k.replace(/\.one$/, ""), `${l} ${k}`).toBeTruthy();
  });
});
