/**
 * Languages end-to-end: a contact's saved language drives the booking email
 * and their public pages; `?lang=` (forwarded by the middleware) overrides it
 * and flips direction; the widget config carries localised strings; the CRM
 * and public API accept and validate a contact's language.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { api, call, cleanupDataIds, createTestOrg, describeDb, req, setScope, sql, sqlOne, type TestOrg } from "./setup";

vi.mock("@/lib/auth/scope", () => import("./setup").then((m) => m.scopeMockFactory()));
vi.mock("@/lib/supabase/server", () => import("./setup").then((m) => m.supabaseMockFactory()));

/** The request the server components see (what the middleware would forward). */
const request = vi.hoisted(() => ({ path: "/", search: "", cookie: null as string | null, acceptLanguage: "en-US" }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-pathname": request.path, "x-search": request.search, "accept-language": request.acceptLanguage }),
  cookies: async () => ({ get: (name: string) => (name === "kh_locale" && request.cookie ? { name, value: request.cookie } : undefined) }),
}));

/** React's per-request `cache` only exists in the server-component build; here every call is its own request. */
vi.mock("react", async (importOriginal) => ({ ...(await importOriginal<typeof import("react")>()), cache: <T>(fn: T) => fn }));

const EMAIL = "camille@example.test";

describeDb("languages flow", () => {
  let org: TestOrg;
  let contactId: string;
  let shareToken: string;

  beforeAll(async () => {
    org = await createTestOrg("i18n");
    setScope(org);
  });
  afterAll(async () => {
    await cleanupDataIds([org.dataId]);
  });
  beforeEach(() => {
    Object.assign(request, { path: "/", search: "", cookie: null, acceptLanguage: "en-US" });
  });

  it("the contacts route stores, normalises, rejects and clears a language", async () => {
    const route = await import("@/app/api/crm/contacts/route");
    const created = await api<{ contact: { id: string; language: string | null } }>(route.POST, "/api/crm/contacts", { json: { full_name: "Camille Durand", email: EMAIL, language: "fr-CA" }, expect: 201 });
    contactId = created.body.contact.id;
    expect(created.body.contact.language).toBe("fr");
    await api(route.PATCH, "/api/crm/contacts", { method: "PATCH", json: { id: contactId, language: "klingon" }, expect: 400 });
    const cleared = await api<{ contact: { language: string | null } }>(route.PATCH, "/api/crm/contacts", { method: "PATCH", json: { id: contactId, language: "" }, expect: 200 });
    expect(cleared.body.contact.language).toBeNull();
    const set = await api<{ contact: { language: string | null } }>(route.PATCH, "/api/crm/contacts", { method: "PATCH", json: { id: contactId, language: "fr" }, expect: 200 });
    expect(set.body.contact.language).toBe("fr");
  });

  it("the public API schema and data layer carry the language", async () => {
    const { ContactCreate, ContactPatch } = await import("@/lib/public-api/schemas");
    expect(ContactCreate.safeParse({ full_name: "A", language: "ja" }).success).toBe(true);
    expect(ContactPatch.safeParse({ language: null }).success).toBe(true);
    expect(ContactPatch.safeParse({ language: "xx" }).success).toBe(false);
    const { createContact, getContact, updateContact } = await import("@/lib/crm/contacts");
    const c = await createContact(org.dataId, { full_name: "Hana", language: "ja" });
    expect(c.language).toBe("ja");
    expect((await updateContact(org.dataId, c.id, { language: null })).language).toBeNull();
    expect((await getContact(org.dataId, contactId))?.language).toBe("fr");
  });

  it("the contact import target maps language codes and names", async () => {
    const { getImportTarget } = await import("@/lib/import/targets");
    const target = getImportTarget("crm_contacts");
    expect(target.fields.map((f) => f.key)).toContain("language");
    await target.insert(org.dataId, [
      { full_name: "Import A", email: "a@import.test", language: "German" },
      { full_name: "Import B", email: "b@import.test", language: "العربية" },
      { full_name: "Import C", email: "c@import.test", language: "Esperanto" },
    ]);
    const rows = await sql<{ email: string; language: string | null }>(`SELECT email, language FROM crm_contacts WHERE user_id = $1 AND email LIKE '%@import.test' ORDER BY email`, [org.dataId]);
    expect(rows.map((r) => r.language)).toEqual(["de", "ar", null]);
  });

  it("a contact with language=fr gets a French booking confirmation in the outbox", async () => {
    const cal = await import("@/app/api/calendar/route");
    const rules = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start_minute: 0, end_minute: 24 * 60 }));
    await api(cal.GET, "/api/calendar", { expect: 200 });
    await api(cal.PATCH, "/api/calendar", { method: "PATCH", json: { timezone: "UTC", rules }, expect: 200 });
    const bt = await import("@/app/api/calendar/booking-types/route");
    await api(bt.POST, "/api/calendar/booking-types", { json: { name: "Intro", slug: "intro", duration_minutes: 30, min_notice_minutes: 0, max_days_ahead: 30 }, expect: 201 });
    const pub = await import("@/app/api/book/[org]/[type]/route");
    const params = { org: org.slug, type: "intro" };
    const open = await api<{ slots: string[] }>(pub.GET, `/api/book/${org.slug}/intro`, { params, expect: 200 });
    const booked = await api<{ cancelPath: string }>(pub.POST, `/api/book/${org.slug}/intro`, {
      // The visitor's browser says English; the saved language wins.
      json: { name: "Camille Durand", email: EMAIL, startsAt: open.body.slots[open.body.slots.length - 1], language: "en-US" },
      params,
      expect: 201,
    });

    const mail = await sqlOne<{ subject: string; body: string }>(`SELECT subject, body FROM notification_outbox WHERE user_id = $1 AND recipient = $2 ORDER BY created_at DESC LIMIT 1`, [org.dataId, EMAIL]);
    const { renderEmail } = await import("@/lib/i18n/email");
    const en = renderEmail("bookingConfirmed", "en");
    const fr = renderEmail("bookingConfirmed", "fr");
    // First words of each template, up to the first placeholder.
    const lead = (s: string) => s.split("{")[0].trim();
    expect(lead(fr.body).length).toBeGreaterThan(2);
    // Only how it starts: the random cancel link can contain any short word, "Hi" included.
    expect(mail?.body.startsWith(lead(fr.body))).toBe(true);
    expect(mail?.body.startsWith(lead(en.body))).toBe(false);
    expect(mail?.subject).not.toContain(lead(en.subject) || "Booking confirmed");
    expect(mail?.body).toContain(booked.body.cancelPath);

    // The self-cancel page it links to is addressed to the same contact.
    request.path = booked.body.cancelPath;
    const { getLayoutI18n } = await import("@/lib/i18n/document");
    expect((await getLayoutI18n()).locale).toBe("fr");
  });

  it("a public quote resolves French for its contact; ?lang=ar resolves dir=rtl", async () => {
    const quotes = await import("@/app/api/quotes/route");
    const created = await api<{ quote: { id: string } }>(quotes.POST, "/api/quotes", {
      json: { contact_id: contactId, currency: "EUR", items: [{ description: "Design", qty: 1, unit_minor: 10_000, tax_rate_bp: 0 }] },
      expect: 201,
    });
    const send = await import("@/app/api/quotes/[id]/send/route");
    const sent = await api<{ path: string }>(send.POST, `/api/quotes/${created.body.quote.id}/send`, { json: {}, params: { id: created.body.quote.id }, expect: 200 });
    shareToken = sent.body.path.split("/").pop() ?? "";

    const { getPublicDocI18n } = await import("@/lib/billing/public-locale");
    const fr = await getPublicDocI18n("quote", shareToken);
    expect(fr.locale).toBe("fr");
    expect(fr.langProps).toEqual({ lang: "fr-FR", dir: "ltr" });
    expect(fr.t("public.pay.title")).not.toBe("Payment");

    const ar = await getPublicDocI18n("quote", shareToken, "ar");
    expect(ar.dir).toBe("rtl");
    expect(ar.langProps).toEqual({ lang: "ar-AE", dir: "rtl" });
  });

  it("public layouts resolve the same language as the page, and ?lang= reaches them through x-search", async () => {
    // Layouts spread this bundle's langProps on their wrapper (asserted statically in public-surfaces.test.ts).
    const { getLayoutI18n } = await import("@/lib/i18n/document");
    request.path = `/p/q/${shareToken}`;
    const fr = await getLayoutI18n();
    expect(fr.langProps).toEqual({ lang: "fr-FR", dir: "ltr" });
    expect(fr.t("public.chrome.documentTitle")).toBe("Document");

    request.search = "?lang=ar";
    const ar = await getLayoutI18n();
    expect(ar.langProps).toEqual({ lang: "ar-AE", dir: "rtl" });
    expect(ar.t("public.chrome.bookTitle")).toMatch(/\p{Script=Arabic}/u);

    // The switcher cookie outranks the contact's language; an unknown ?lang= is ignored.
    Object.assign(request, { search: "?lang=xx", cookie: "de" });
    expect((await getLayoutI18n()).locale).toBe("de");
  });

  it("org pages follow ?lang=, and every org-slug surface resolves its org", async () => {
    const { getLayoutI18n } = await import("@/lib/i18n/document");
    const { publicRecipient } = await import("@/lib/i18n/public-recipient");
    for (const path of [`/book/${org.slug}/intro`, `/help/${org.slug}`, `/join/${org.slug}/x`, `/learn/${org.slug}`, `/give/${org.slug}`, `/events/${org.slug}`, `/careers/${org.slug}`, `/reviews/${org.slug}`]) {
      expect((await publicRecipient(path)).dataId, path).toBe(org.dataId);
    }
    expect(await publicRecipient("/tickets/not-a-token")).toEqual({ dataId: null, contactId: null, contactLanguage: null });
    Object.assign(request, { path: `/book/${org.slug}/intro`, search: "?lang=es" });
    const es = await getLayoutI18n();
    expect(es.langProps).toEqual({ lang: "es-ES", dir: "ltr" });
    expect(es.t("public.chrome.bookTitle")).not.toBe("Book a time");
  });

  it("widget config returns localised strings and direction", async () => {
    const siteId = randomUUID();
    await sql(
      `INSERT INTO sites (id, user_id, title, html, allowed_origins, widget_config, created_at, updated_at) VALUES ($1, $2, 'Shop', '<html><body></body></html>', '*', $3, NOW(), NOW())`,
      [siteId, org.dataId, JSON.stringify({ modes: { chat: true, lead: true, booking: false, help: false } })]
    );
    const cfg = await import("@/app/api/widget/config/[siteId]/route");
    type Config = { locale: string; dir: string; strings: Record<string, string> };
    const get = (q: string) => call<Config>(cfg.GET, req(`/api/widget/config/${siteId}${q}`), { siteId }, 200).then((r) => r.body);
    const fr = await get("?lang=fr");
    expect(fr.dir).toBe("ltr");
    expect(fr.strings.Send).toBe("Envoyer");
    const ar = await get("?lang=ar");
    expect(ar).toMatchObject({ locale: "ar-AE", dir: "rtl" });
    expect(ar.strings["Chat with us"]).toBeTruthy();
    expect((await get("")).strings).toEqual({});
  });
});
