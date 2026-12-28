/** Text from strangers: it may not become page code, a script link or a way around the phone company's signature. */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ query: vi.fn<(sql: string) => Promise<unknown[]>>(async () => []), queryOne: vi.fn(async () => null), withRetry: vi.fn() }));
vi.mock("@/lib/dsql", () => db);

import { markdownToHtml } from "@/lib/marketing/render";
import { renderMarkdown } from "@/lib/privacy/markdown";
import { authorizeTwilioRequest, twilioSignature } from "@/lib/twilio-webhook";
import { webPage } from "@/lib/webchat/session";

/** The only tags the converters may write, with quoted attributes. Anything else that starts with "<" is a break-out. */
const ALLOWED = /<\/?(?:p|strong|em|code|ul|ol|li|h[1-6]|hr|br)(?: style="[^"<>]*")?\s*\/?>|<a href="(?:https?:\/\/|mailto:|\/|\{\{)[^"]*"(?: (?:rel|style)="[^"<>]*")*>|<\/a>/g;
const unsafe = (html: string) => html.replace(ALLOWED, "").includes("<");

const PARTS = ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>", "\"", "'", ">", "<", "**", "*", "`", "[a](javascript:alert(1))", "[a](https://x.test/\" onmouseover=\"alert(1))",
  "[a](https://x.test/", ")", "[", "](", "# ", "- ", "1. ", "\n", "\n\n", "data:text/html,", "JaVaScRiPt:", "&lt;", "&#60;svg/onload=alert(1)&#62;", "{{first_name}}", "a", " ", "\u0000", "/x", "mailto:a@b.co"];

describe("text shown as a page", () => {
  it("never turns typed text into page code, in any mix of 20,000 tries", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const broken: string[] = [];
    for (let i = 0; i < 20_000; i++) {
      const text = Array.from({ length: 1 + next(9) }, () => PARTS[next(PARTS.length)]).join("");
      for (const html of [markdownToHtml(text), renderMarkdown(text)]) if (unsafe(html)) broken.push(`${JSON.stringify(text)} -> ${html}`);
    }
    expect(broken.slice(0, 3)).toEqual([]);
  });

  it("the check itself notices a break-out", () => {
    expect(unsafe("<p>ok</p><script>1</script>")).toBe(true);
    expect(unsafe('<a href="https://x.test" onclick="x()">a</a>')).toBe(true);
    expect(unsafe('<a href="javascript:x()">a</a>')).toBe(true);
  });

  it("keeps only web addresses as a chat visitor's page", () => {
    expect(webPage("https://shop.test/a?b=1")).toBe("https://shop.test/a?b=1");
    for (const bad of ["javascript:alert(1)", " JaVaScRiPt:alert(1)", "data:text/html,x", "//x.test", "", null]) expect(webPage(bad)).toBeNull();
  });
});

describe("messages that claim to come from the phone company", () => {
  afterEach(() => vi.unstubAllEnvs());
  const url = "https://app.test/api/integrations/sms/webhook";
  const params = new URLSearchParams({ To: "+15550001111", From: "+15550002222", Body: "hi" });
  const ask = async (signature?: string) => {
    db.query.mockResolvedValue([{ user_id: "org", messaging_auto_reply: true, twilio_auth_token: "test-only" }]);
    const req = new NextRequest(url, { method: "POST", headers: signature ? { "x-twilio-signature": signature } : {} });
    const out = await authorizeTwilioRequest(req, params, "+15550001111", () => { throw new Error("known number"); });
    return "status" in out ? out.status : out.user_id;
  };

  it("are refused without the right signature, also when the test switch is left on in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("TWILIO_SKIP_SIGNATURE_VERIFICATION", "true");
    expect(await ask()).toBe(403);
    expect(await ask(twilioSignature(url, params, "another-token"))).toBe(403);
    expect(await ask(twilioSignature(url, params, "test-only"))).toBe("org");
  });
});
