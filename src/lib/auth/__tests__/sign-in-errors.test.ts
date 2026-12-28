import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { signInErrorCode, signInErrorMessage } from "@/lib/auth/sign-in-errors";

describe("what the sign-in page says because of its address", () => {
  it("never shows words taken from the link", () => {
    const planted = "Your account is locked. Call 0800 000 000";
    expect(signInErrorMessage(planted)).toBe(signInErrorMessage("signin_failed"));
    expect(signInErrorMessage("%")).toBe(signInErrorMessage("signin_failed"));
    expect(signInErrorMessage("toString")).toBe(signInErrorMessage("signin_failed"));
    expect(signInErrorMessage(null)).toBeNull();
    expect(signInErrorMessage("missing_code")).toBeNull();
  });
  it("turns the sign-in provider's words into a code", () => {
    expect(signInErrorCode("Email link is invalid or has expired")).toBe("link_expired");
    expect(signInErrorCode("both auth code and code verifier should be non-empty")).toBe("same_browser");
    expect(signInErrorCode("unexpected_failure")).toBe("signin_failed");
  });
  it("is what the page and the callback use", () => {
    const page = readFileSync("src/app/login/page.tsx", "utf8");
    expect(page).toContain("signInErrorMessage(urlError)");
    expect(page).not.toContain("decodeURIComponent(urlError)");
    expect(readFileSync("src/app/auth/callback/route.ts", "utf8")).not.toContain("encodeURIComponent(");
  });
});

describe("messages every workspace's admins see", () => {
  it("name no personal address", () => {
    for (const file of ["src/app/api/integrations/test/route.ts", "src/app/(app)/settings/integrations/page.tsx", "src/lib/user-integrations.ts"]) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/[A-Za-z0-9._+-]+@(gmail|yahoo|outlook|hotmail|icloud)\.com/);
    }
  });
});
