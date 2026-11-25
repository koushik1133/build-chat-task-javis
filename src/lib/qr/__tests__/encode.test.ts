import { describe, expect, it } from "vitest";
import {
  alignmentPositions,
  buildMatrix,
  byteCapacity,
  chooseVersion,
  encodeDataCodewords,
  encodeQr,
  formatInfoBits,
  functionModules,
  interleaveWithEcc,
  maskBit,
  qrToSvg,
  reedSolomonRemainder,
  versionInfoBits,
  type QrEcc,
  type QrMatrix,
} from "../encode";

/** Read the data area back in zigzag order, unmasking — an independent inverse of placement. */
function readCodewords(m: QrMatrix, count: number): number[] {
  const fn = functionModules(m.version);
  const bits: number[] = [];
  const s = m.size;
  for (let right = s - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < s; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? s - 1 - vert : vert;
        if (fn[y][x]) continue;
        bits.push((m.modules[y][x] !== maskBit(m.mask, x, y)) ? 1 : 0);
      }
    }
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k];
    out.push(b);
  }
  return out;
}

/** Both format-info copies as 15-bit integers (bit 0 first, per the placement order). */
function readFormat(m: QrMatrix): [number, number] {
  const s = m.size;
  const g = (x: number, y: number) => (m.modules[y][x] ? 1 : 0);
  const a: number[] = [];
  for (let i = 0; i <= 5; i++) a.push(g(8, i));
  a.push(g(8, 7), g(8, 8), g(7, 8));
  for (let i = 9; i < 15; i++) a.push(g(14 - i, 8));
  const b: number[] = [];
  for (let i = 0; i < 8; i++) b.push(g(s - 1 - i, 8));
  for (let i = 8; i < 15; i++) b.push(g(8, s - 15 + i));
  const toInt = (arr: number[]) => arr.reduce((acc, bit, i) => acc | (bit << i), 0);
  return [toInt(a), toInt(b)];
}

function finderAt(m: QrMatrix, x0: number, y0: number): boolean {
  for (let dy = 0; dy < 7; dy++) {
    for (let dx = 0; dx < 7; dx++) {
      const d = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
      if (m.modules[y0 + dy][x0 + dx] !== (d !== 2)) return false;
    }
  }
  return true;
}

describe("Reed-Solomon (ISO 18004 vectors)", () => {
  it("Annex I example: 01234567 at 1-M", () => {
    const data = [0x10, 0x20, 0x0c, 0x56, 0x61, 0x80, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11];
    expect(Array.from(reedSolomonRemainder(data, 10))).toEqual([0xa5, 0x24, 0xd4, 0xc1, 0xed, 0x36, 0xc7, 0x87, 0x2c, 0x55]);
  });
  it("HELLO WORLD at 1-M", () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(Array.from(reedSolomonRemainder(data, 10))).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });
});

describe("BCH words", () => {
  it("format info for mask 0 at each level", () => {
    expect(formatInfoBits("L", 0)).toBe(0b111011111000100);
    expect(formatInfoBits("M", 0)).toBe(0b101010000010010);
    expect(formatInfoBits("Q", 0)).toBe(0b011010101011111);
    expect(formatInfoBits("H", 0)).toBe(0b001011010001001);
  });
  it("format info for other masks (known table rows)", () => {
    expect(formatInfoBits("L", 4)).toBe(0b110011000101111);
    expect(formatInfoBits("M", 2)).toBe(0b101111001111100);
    expect(formatInfoBits("H", 7)).toBe(0b000100000111011);
  });
  it("version info", () => {
    expect(versionInfoBits(7)).toBe(0x07c94);
    expect(versionInfoBits(8)).toBe(0x085bc);
    expect(versionInfoBits(10)).toBe(0x0a4d3);
  });
});

describe("capacity and version selection", () => {
  it("matches the byte-mode capacity table for M", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => byteCapacity(v, "M"))).toEqual([14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
    expect(byteCapacity(1, "L")).toBe(17);
    expect(byteCapacity(1, "H")).toBe(7);
    expect(byteCapacity(10, "H")).toBe(119);
  });
  it("chooses the smallest fitting version and rejects oversize payloads", () => {
    expect(encodeQr("hi").version).toBe(1);
    expect(encodeQr("hi").size).toBe(21);
    expect(chooseVersion(100, "M")).toBe(6);
    expect(encodeQr("x".repeat(213)).version).toBe(10);
    expect(() => encodeQr("x".repeat(214))).toThrow(/too long/);
    expect(chooseVersion(5, "M", 3)).toBe(3);
  });
  it("alignment centres", () => {
    expect(alignmentPositions(1)).toEqual([]);
    expect(alignmentPositions(2)).toEqual([6, 18]);
    expect(alignmentPositions(7)).toEqual([6, 22, 38]);
    expect(alignmentPositions(10)).toEqual([6, 28, 50]);
  });
});

describe("data codewords", () => {
  it("byte-mode header, payload, terminator and pad bytes", () => {
    const cw = encodeDataCodewords(new TextEncoder().encode("A"), 1, "M");
    // 0100 | 00000001 | 01000001 | 0000 → 0x40 0x14 0x10 then EC 11 EC 11 …
    expect(Array.from(cw.slice(0, 6))).toEqual([0x40, 0x14, 0x10, 0xec, 0x11, 0xec]);
    expect(cw.length).toBe(16);
  });
  it("interleaves short and long blocks (5-Q has 2×15 + 2×16 data codewords)", () => {
    const data = Uint8Array.from({ length: 62 }, (_, i) => i);
    const out = interleaveWithEcc(data, 5, "Q");
    expect(out.length).toBe(134);
    // First column takes byte 0 of each block: blocks start at 0, 15, 30, 46.
    expect(Array.from(out.slice(0, 4))).toEqual([0, 15, 30, 46]);
    // The extra data codeword of the long blocks (index 15 within block) comes last among data.
    expect(Array.from(out.slice(60, 62))).toEqual([45, 61]);
  });
});

describe("matrix structure", () => {
  const cases: Array<[string, QrEcc, number]> = [["https://example.test/t/abc", "M", 3], ["KHT1:ABCDE12345:sig", "Q", 1], ["x".repeat(150), "M", 8], ["y".repeat(200), "L", 7]];
  for (const [payload, ecc] of cases) {
    it(`finders, timing, dark module, format copies for ${payload.length} bytes at ${ecc}`, () => {
      const m = encodeQr(payload, { ecc });
      const s = m.size;
      expect(finderAt(m, 0, 0) && finderAt(m, s - 7, 0) && finderAt(m, 0, s - 7)).toBe(true);
      for (let i = 8; i < s - 8; i++) {
        expect(m.modules[6][i]).toBe(i % 2 === 0);
        expect(m.modules[i][6]).toBe(i % 2 === 0);
      }
      expect(m.modules[4 * m.version + 9][8]).toBe(true);
      const [a, b] = readFormat(m);
      expect(a).toBe(formatInfoBits(ecc, m.mask));
      expect(b).toBe(formatInfoBits(ecc, m.mask));
    });
  }

  it("round-trips the HELLO WORLD 1-M codewords through placement and every mask", () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    const all = Uint8Array.from([...data, 196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
    for (let mask = 0; mask < 8; mask++) {
      const m = buildMatrix(all, 1, "M", mask);
      expect(readCodewords(m, 26)).toEqual(Array.from(all));
    }
  });

  it("round-trips an encoded payload end to end (v7+ with version info)", () => {
    const payload = "https://events.example.test/tickets/" + "z".repeat(80);
    const m = encodeQr(payload, { ecc: "M" });
    expect(m.version).toBe(7);
    const expected = interleaveWithEcc(encodeDataCodewords(new TextEncoder().encode(payload), 7, "M"), 7, "M");
    expect(readCodewords(m, expected.length)).toEqual(Array.from(expected));
    // Version info block, bottom-left copy, bit 0 at (0, size-11).
    expect(m.modules[m.size - 11][0]).toBe((versionInfoBits(7) & 1) === 1);
  });

  it("auto mask is deterministic and forced masks are honoured", () => {
    expect(encodeQr("same input").mask).toBe(encodeQr("same input").mask);
    expect(encodeQr("same input", { mask: 5 }).mask).toBe(5);
    expect(() => encodeQr("x", { mask: 9 })).toThrow();
  });
});

describe("svg", () => {
  it("renders a quiet zone and escapes the title", () => {
    const m = encodeQr("hello");
    const svg = qrToSvg(m, { scale: 2, title: 'Ticket "A"<x>' });
    expect(svg).toContain(`viewBox="0 0 29 29"`);
    expect(svg).toContain(`width="58"`);
    expect(svg).toContain(`aria-label="Ticket Ax"`);
    // Top-left finder starts at the margin (4,4).
    expect(svg).toContain("M4 4h7v1h-7z");
    expect(qrToSvg(m, { dark: "red;}" })).toContain('fill="#000"');
  });
});
