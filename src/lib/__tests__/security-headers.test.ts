import { describe, expect, it } from "vitest";
import { buildSecurityHeaders } from "@/lib/security-headers";

const env = { isDev: false, supabaseUrl: "https://x.supabase.co", cspEnforce: false, embeddable: false };
const header = (key: string, over: Partial<typeof env> = {}) => buildSecurityHeaders({ ...env, ...over }).find((h) => h.key === key)?.value;

describe("Permissions-Policy", () => {
  it("lets the app's own pages use the camera (till and door scanning) and location (time clock)", () => {
    expect(header("Permissions-Policy")).toBe("camera=(self), microphone=(), geolocation=(self)");
  });
  it("gives pages that other sites may embed none of them", () => {
    expect(header("Permissions-Policy", { embeddable: true })).toBe("camera=(), microphone=(), geolocation=()");
  });
});

it("only the embeddable pages may be framed", () => {
  expect(header("X-Frame-Options")).toBe("DENY");
  expect(header("X-Frame-Options", { embeddable: true })).toBeUndefined();
});
