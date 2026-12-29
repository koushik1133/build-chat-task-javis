import { describe, expect, it } from "vitest";
import { barcodeProblem, ean13Check, ean13Modules, encodeBarcode, isEan13 } from "../encode";

describe("EAN-13", () => {
  it("draws the known pattern of 5901234123457", () => {
    expect(ean13Modules("5901234123457")).toBe("10100010110100111011001100100110111101001110101010110011011011001000010101110010011101000100101");
  });
  it("checks the last digit", () => {
    expect(ean13Check("400638133393")).toBe(1);
    expect(isEan13("4006381333931")).toBe(true);
    expect(isEan13("4006381333932")).toBe(false);
    expect(isEan13("123456789012")).toBe(false);
  });
  it("is used only when the check digit is right", () => {
    expect(encodeBarcode("4006381333931")).toMatchObject({ kind: "ean13", modules: 95, quiet: 11 });
    expect(encodeBarcode("4006381333932").kind).toBe("code128");
  });
});

describe("Code 128", () => {
  it("draws start, data, checksum and stop", () => {
    const b = encodeBarcode("PJJ123C");
    // 104 + 48·1 + 42·2 + 42·3 + 17·4 + 18·5 + 19·6 + 35·7 = 879, and 879 mod 103 = 55.
    expect(b.widths.slice(-13, -7).join("")).toBe("311321");
    expect(b.widths.slice(0, 6).join("")).toBe("211214");
    expect(b.modules).toBe(11 * 9 + 13);
  });
  it("refuses what it cannot hold, in plain words", () => {
    expect(barcodeProblem("")).toMatch(/no barcode or SKU/);
    expect(barcodeProblem("é1")).toMatch(/plain letters/);
    expect(barcodeProblem("A".repeat(49))).toMatch(/longer than 48/);
    expect(barcodeProblem("A".repeat(48))).toBeNull();
    expect(() => encodeBarcode("कप")).toThrow(/plain letters/);
  });
});
