import { describe, expect, it } from "vitest";
import { canClaimSsoDomain, emailDomain, isPublicMailDomain } from "@/lib/sso/domains";

describe("canClaimSsoDomain", () => {
  it("lets someone claim the domain they sign in with", () => {
    expect(canClaimSsoDomain({ email: "ceo@acme.com" }, "ACME.com")).toBe(true);
  });
  it("refuses any other domain, however it was reached", () => {
    expect(canClaimSsoDomain({ email: "ceo@acme.com" }, "victim.com")).toBe(false);
    expect(canClaimSsoDomain({ email: null }, "acme.com")).toBe(false);
  });
  it("never allows public mailbox providers, even for their own users", () => {
    expect(canClaimSsoDomain({ email: "someone@gmail.com" }, "gmail.com")).toBe(false);
    expect(isPublicMailDomain("Outlook.com")).toBe(true);
    expect(emailDomain("a@b@C.com")).toBe("c.com");
    expect(emailDomain("nope")).toBeNull();
  });
});
