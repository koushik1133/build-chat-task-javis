import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const queryOne = vi.fn();
vi.mock("@/lib/dsql", () => ({
  query: (...args: unknown[]) => query(...args),
  queryOne: (...args: unknown[]) => queryOne(...args),
  withRetry: async <T,>(fn: () => Promise<T>) => fn(),
}));

const sendEmailUnified = vi.fn(async () => ({ success: true, message: "ok" }));
vi.mock("@/lib/email-sender", () => ({ sendEmailUnified: () => sendEmailUnified() }));
// partner.example has no DNS; the SSRF guard has its own tests (webhooks/__tests__/outbound-guard.test.ts).
vi.mock("@/lib/webhooks/url", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/webhooks/url")>()), outboundUrlRefusal: async () => null }));

import { channelStatus } from "@/lib/notifications/status";
import { dispatch } from "@/lib/notifications/channels";
import { sendNow } from "@/lib/notifications/immediate";
import { channelStatusFor } from "@/lib/notifications/status";
import { drainOutbox, enqueueNotification } from "@/lib/notifications/outbox";

const ENV_KEYS = ["RESEND_API_KEY", "EMAIL_PROVIDER", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  query.mockReset();
  queryOne.mockReset();
  sendEmailUnified.mockClear();
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
});

describe("channelStatus", () => {
  it("is simulated for email/sms/whatsapp without provider env", () => {
    expect(channelStatus()).toEqual({ email: "simulated", sms: "simulated", whatsapp: "simulated", in_app: "live", webhook: "live", push: "simulated" });
  });

  it("goes live when RESEND_API_KEY and TWILIO_* are set", () => {
    process.env.RESEND_API_KEY = "re_test";
    process.env.TWILIO_ACCOUNT_SID = "AC1";
    process.env.TWILIO_AUTH_TOKEN = "tok";
    process.env.TWILIO_FROM_NUMBER = "+15550000000";
    expect(channelStatus()).toMatchObject({ email: "live", sms: "live", whatsapp: "live" });
  });
});

describe("dispatch", () => {
  const msg = { recipient: "a@b.c", subject: "Your code", body: "123456", data: null };

  it("simulates email when no provider is configured", async () => {
    const out = await dispatch({ ...msg, channel: "email" });
    expect(out.status).toBe("simulated");
    expect(sendEmailUnified).not.toHaveBeenCalled();
  });

  it("sends email through the provider when RESEND_API_KEY is set", async () => {
    process.env.RESEND_API_KEY = "re_test";
    const out = await dispatch({ ...msg, channel: "email" });
    expect(out.status).toBe("sent");
    expect(sendEmailUnified).toHaveBeenCalledTimes(1);
  });

  it("simulates sms without Twilio and posts to Twilio with it", async () => {
    expect((await dispatch({ ...msg, channel: "sms", recipient: "+15551234567" })).status).toBe("simulated");

    process.env.TWILIO_ACCOUNT_SID = "AC1";
    process.env.TWILIO_AUTH_TOKEN = "tok";
    process.env.TWILIO_FROM_NUMBER = "+15550000000";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ sid: "SM1" }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await dispatch({ ...msg, channel: "whatsapp", recipient: "+15551234567" });
    expect(out).toEqual({ status: "sent", providerId: "SM1" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("api.twilio.com");
    expect(String(init.body)).toContain("whatsapp%3A%2B15551234567");
  });

  it("texts from the workspace's own number first, the shared one second", async () => {
    process.env.TWILIO_ACCOUNT_SID = "ACshared";
    process.env.TWILIO_AUTH_TOKEN = "tok";
    process.env.TWILIO_FROM_NUMBER = "+15550000000";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ sid: "SM1" }), { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const sms = { ...msg, channel: "sms" as const, recipient: "+15551234567", ownerId: "org" };
    queryOne.mockResolvedValueOnce({ twilio_sid: "ACown", twilio_auth_token: "own", twilio_from_number: "+15559999999" });
    expect((await dispatch(sms)).status).toBe("sent");
    queryOne.mockResolvedValueOnce({ twilio_sid: "ACown", twilio_auth_token: null, twilio_from_number: null });
    await dispatch(sms);
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0][0]).toContain("/ACown/");
    expect(String(calls[0][1].body)).toContain("From=%2B15559999999");
    expect(calls[1][0]).toContain("/ACshared/");
  });

  it("shows texts as live for a workspace with its own number", async () => {
    queryOne.mockResolvedValueOnce({ twilio_sid: "ACown", twilio_auth_token: "own", twilio_from_number: "+15559999999" });
    expect(await channelStatusFor("org")).toMatchObject({ sms: "live", whatsapp: "live", email: "simulated" });
    queryOne.mockResolvedValueOnce(null);
    expect(await channelStatusFor("org")).toMatchObject({ sms: "simulated" });
  });

  it("never forwards the internal ownerId to a webhook endpoint", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await dispatch({ ...msg, channel: "webhook", recipient: "https://partner.example/hook", data: { kind: "lead" }, ownerId: "owner-user-id" });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as { data: Record<string, unknown> };
    expect(body.data).toEqual({ kind: "lead" });
    expect(String(init.body)).not.toContain("owner-user-id");
  });

  it("marks in_app sent immediately and rejects bad webhook URLs", async () => {
    expect((await dispatch({ ...msg, channel: "in_app" })).status).toBe("sent");
    await expect(dispatch({ ...msg, channel: "webhook", recipient: "not a url" })).rejects.toThrow(/valid URL/);
  });
});

describe("enqueueNotification + drainOutbox", () => {
  it("inserts a queued row", async () => {
    query.mockResolvedValue([]);
    const id = await enqueueNotification("org", { channel: "email", recipient: "a@b.c", subject: "Hi", body: "x", data: { k: 1 } });
    expect(id).toMatch(/[0-9a-f-]{36}/);
    const [sql, values] = query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain("INSERT INTO notification_outbox");
    expect(values.slice(1, 7)).toEqual(["org", "email", "a@b.c", "Hi", "x", '{"k":1}']);
  });

  it("rejects unknown channels", async () => {
    await expect(enqueueNotification("org", { channel: "pigeon" as never, recipient: "x" })).rejects.toThrow(/unknown channel/);
  });

  it("drains due rows and records simulated status", async () => {
    const row = {
      id: "n1", user_id: "org", channel: "email", recipient: "a@b.c", subject: "Code", body: "999",
      data: null, status: "queued", attempts: 1, error: null, scheduled_at: "", sent_at: null, read_at: null, created_at: "",
    };
    query.mockImplementation(async (sql: string) => (sql.includes("ROW_NUMBER()") ? [{ id: "n1", user_id: "org", channel: "email" }] : []));
    queryOne.mockResolvedValue(row);
    const res = await drainOutbox(10);
    expect(res).toEqual({ claimed: 1, sent: 0, simulated: 1, failed: 0 });
    // A full batch says there may be more, so the worker comes back for it.
    expect((await drainOutbox(1)).more).toBe(true);
    const update = query.mock.calls.find(([sql]) => String(sql).includes("SET status = $2, sent_at"));
    expect(update?.[1]).toEqual(["n1", "simulated"]);
  });

  it("passes the row owner to the channel as a separate field, not inside data", async () => {
    const row = {
      id: "n3", user_id: "owner-user-id", channel: "webhook", recipient: "https://partner.example/hook", subject: "s", body: "b",
      data: '{"kind":"lead"}', status: "queued", attempts: 1, error: null, scheduled_at: "", sent_at: null, read_at: null, created_at: "",
    };
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    query.mockImplementation(async (sql: string) => (sql.includes("ROW_NUMBER()") ? [{ id: "n3", user_id: "owner-user-id", channel: "webhook" }] : []));
    queryOne.mockResolvedValue(row);
    const res = await drainOutbox(10);
    expect(res.sent).toBe(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(init.body)).not.toContain("owner-user-id");
    expect(JSON.parse(String(init.body)).data).toEqual({ kind: "lead" });
  });

  it("requeues on error and fails after the last attempt", async () => {
    const row = {
      id: "n2", user_id: "org", channel: "webhook", recipient: "https://example.test/hook", subject: null, body: null,
      data: null, status: "queued", attempts: 3, error: null, scheduled_at: "", sent_at: null, read_at: null, created_at: "",
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    query.mockImplementation(async (sql: string) => (sql.includes("ROW_NUMBER()") ? [{ id: "n2", user_id: "org", channel: "webhook" }] : []));
    queryOne.mockResolvedValue(row);
    const res = await drainOutbox(10);
    expect(res.failed).toBe(1);
    const update = query.mock.calls.find(([sql]) => String(sql).includes("SET status = $2, error = $3"));
    expect(update?.[1]?.[1]).toBe("failed");
    spy.mockRestore();
  });
});

describe("a message that went out", () => {
  it("is not queued again when marking it as sent fails", async () => {
    process.env.RESEND_API_KEY = "re_test";
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    query.mockImplementation(async (sql: string) => {
      if (sql.includes("ROW_NUMBER()")) return [{ id: "n9", user_id: "org", channel: "email" }];
      if (sql.includes("sent_at = NOW(), error = NULL")) throw new Error("connection lost");
      return [];
    });
    queryOne.mockResolvedValue({ id: "n9", user_id: "org", channel: "email", recipient: "a@b.c", subject: "s", body: "b", data: null, status: "queued", attempts: 3 });
    expect(await drainOutbox(10)).toMatchObject({ claimed: 1, sent: 1, failed: 0 });
    expect(query.mock.calls.some(([sql]) => String(sql).includes("SET status = $2, error = $3"))).toBe(false);
    spy.mockRestore();
  });
});

describe("sendNow", () => {
  const code = { channel: "email" as const, recipient: "a@b.c", subject: "Your code", body: "Code 123456", data: { kind: "quote_otp", url: "https://x.test/secret" } };
  afterEach(() => vi.unstubAllEnvs());

  it("sends at once and keeps the code and link out of the outbox", async () => {
    process.env.RESEND_API_KEY = "re_test";
    query.mockResolvedValue([]);
    queryOne.mockResolvedValue(null);
    expect(await sendNow("org", code)).toBe(true);
    expect(sendEmailUnified).toHaveBeenCalledTimes(1);
    const stored = JSON.stringify(query.mock.calls);
    expect(stored).toContain("quote_otp");
    expect(stored).not.toContain("123456");
    expect(stored).not.toContain("secret");
  });

  it("gives up on a provider that never answers", async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      process.env.RESEND_API_KEY = "re_test";
      sendEmailUnified.mockReturnValueOnce(new Promise(() => {}));
      const sent = sendNow("org", code);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(await sent).toBe(false);
    } finally {
      vi.useRealTimers();
      spy.mockRestore();
    }
  });

  it("reports a refusal by the provider, and a production server without email", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    process.env.RESEND_API_KEY = "re_test";
    sendEmailUnified.mockResolvedValueOnce({ success: false, message: "Resend failed" });
    expect(await sendNow("org", code)).toBe(false);
    delete process.env.RESEND_API_KEY;
    vi.stubEnv("NODE_ENV", "production");
    expect(await sendNow("org", code)).toBe(false);
    spy.mockRestore();
  });
});
