import { afterEach, describe, expect, it, vi } from "vitest";
import { parseScan, signTicketPayload } from "../qr-sign";
import { byteCapacity, encodeQr } from "@/lib/qr/encode";

describe("ticket QR signing", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("round-trips a signed payload", () => {
    const p = signTicketPayload("ABCDE12345");
    expect(p).toMatch(/^KHT1\.ABCDE12345\.[A-Za-z0-9_-]{16}$/);
    expect(parseScan(p)).toEqual({ kind: "qr", code: "ABCDE12345" });
  });
  it("rejects a tampered code or signature", () => {
    const p = signTicketPayload("ABCDE12345");
    expect(parseScan(p.replace("ABCDE12345", "ABCDE12346")).kind).toBe("forged");
    const sig = p.split(".")[2];
    const flipped = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
    expect(parseScan(`KHT1.ABCDE12345.${flipped}`).kind).toBe("forged");
    expect(parseScan("KHT1.short.sig").kind).toBe("malformed");
  });
  it("a different key does not verify", () => {
    vi.stubEnv("TICKETING_QR_SECRET", "first-secret-value-123");
    const p = signTicketPayload("ABCDE12345");
    vi.stubEnv("TICKETING_QR_SECRET", "second-secret-value-456");
    expect(parseScan(p).kind).toBe("forged");
  });
  it("typed codes are normalised; junk is malformed", () => {
    expect(parseScan("abcde-12345")).toEqual({ kind: "typed", code: "ABCDE12345" });
    expect(parseScan("hello")).toEqual({ kind: "malformed" });
  });
  it("payload fits a small QR (version ≤ 3 at M)", () => {
    const p = signTicketPayload("ABCDE12345");
    expect(p.length).toBeLessThanOrEqual(byteCapacity(3, "M"));
    expect(encodeQr(p, { ecc: "M" }).version).toBeLessThanOrEqual(3);
  });
});
