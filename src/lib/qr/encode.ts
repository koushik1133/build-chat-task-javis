/**
 * Small dependency-free QR Code encoder (ISO/IEC 18004), client-safe.
 *
 * Scope: byte mode only (strings are UTF-8 encoded), versions 1–10, all four
 * error-correction levels (default M), automatic mask selection with the four
 * standard penalty rules. Enough for ticket payloads, pay links and short URLs
 * (v10-M carries 213 bytes).
 *
 * Layout: modules[y][x], true = dark. Output helpers render a compact SVG
 * path (one rect run per horizontal stretch of dark modules) with a quiet zone.
 */

export type QrEcc = "L" | "M" | "Q" | "H";

export interface QrMatrix {
  size: number;
  version: number;
  ecc: QrEcc;
  mask: number;
  modules: boolean[][];
}

export interface QrOptions {
  ecc?: QrEcc;
  minVersion?: number;
  maxVersion?: number;
  /** Force a mask 0–7 (otherwise the lowest-penalty mask wins). */
  mask?: number;
}

export const QR_MAX_VERSION = 10;

/* ── tables (index 0 unused, versions 1–10) ─────────────────────────────── */

const ECC_PER_BLOCK: Record<QrEcc, readonly number[]> = {
  L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
  Q: [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24],
  H: [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28],
};

const NUM_BLOCKS: Record<QrEcc, readonly number[]> = {
  L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4],
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
  Q: [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8],
  H: [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8],
};

/** Two-bit format indicator per level (note: not alphabetical). */
const FORMAT_BITS: Record<QrEcc, number> = { L: 1, M: 0, Q: 3, H: 2 };

export function qrSize(version: number): number {
  return version * 4 + 17;
}

/** Modules available for data + EC after function patterns (ISO formula). */
function rawDataModules(ver: number): number {
  let result = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (ver >= 7) result -= 36;
  }
  return result;
}

/** Data codewords (excluding EC) for a version / level. */
export function dataCodewords(ver: number, ecc: QrEcc): number {
  return Math.floor(rawDataModules(ver) / 8) - ECC_PER_BLOCK[ecc][ver] * NUM_BLOCKS[ecc][ver];
}

/** Max payload bytes in byte mode. */
export function byteCapacity(ver: number, ecc: QrEcc): number {
  const countBits = ver <= 9 ? 8 : 16;
  return Math.floor((dataCodewords(ver, ecc) * 8 - 4 - countBits) / 8);
}

export function alignmentPositions(ver: number): number[] {
  if (ver === 1) return [];
  const numAlign = Math.floor(ver / 7) + 2;
  const size = qrSize(ver);
  const step = Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const out = [6];
  for (let pos = size - 7; out.length < numAlign; pos -= step) out.splice(1, 0, pos);
  return out;
}

/* ── Reed–Solomon over GF(256), polynomial 0x11d ────────────────────────── */

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree: number): number[] {
  const result = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < result.length) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

/** EC codewords for one block (exported for test vectors). */
export function reedSolomonRemainder(data: ArrayLike<number>, degree: number): Uint8Array {
  const div = rsDivisor(degree);
  const result = new Array<number>(degree).fill(0);
  for (let k = 0; k < data.length; k++) {
    const factor = data[k] ^ (result.shift() as number);
    result.push(0);
    for (let i = 0; i < div.length; i++) result[i] ^= gfMul(div[i], factor);
  }
  return Uint8Array.from(result);
}

/* ── BCH codes for format / version info ────────────────────────────────── */

/** 15-bit format word (already XOR-masked with 0x5412). */
export function formatInfoBits(ecc: QrEcc, mask: number): number {
  const data = (FORMAT_BITS[ecc] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** 18-bit version word for v7+. */
export function versionInfoBits(ver: number): number {
  let rem = ver;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (ver << 12) | rem;
}

/* ── data encoding ──────────────────────────────────────────────────────── */

function toBytes(data: string | Uint8Array): Uint8Array {
  return typeof data === "string" ? new TextEncoder().encode(data) : data;
}

/** Byte-mode bit stream → padded data codewords for `ver`/`ecc`. */
export function encodeDataCodewords(bytes: Uint8Array, ver: number, ecc: QrEcc): Uint8Array {
  const cap = dataCodewords(ver, ecc);
  const bits: number[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, ver <= 9 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  if (bits.length > cap * 8) throw new Error("QR payload does not fit this version");
  push(0, Math.min(4, cap * 8 - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  const out = new Uint8Array(cap);
  for (let i = 0; i < bits.length; i++) out[i >>> 3] |= bits[i] << (7 - (i & 7));
  for (let i = bits.length / 8, pad = 0xec; i < cap; i++, pad ^= 0xec ^ 0x11) out[i] = pad;
  return out;
}

/** Split into blocks, append EC, interleave (ISO 18004 §7.6). */
export function interleaveWithEcc(data: Uint8Array, ver: number, ecc: QrEcc): Uint8Array {
  const numBlocks = NUM_BLOCKS[ecc][ver];
  const eccLen = ECC_PER_BLOCK[ecc][ver];
  const raw = Math.floor(rawDataModules(ver) / 8);
  const numShort = numBlocks - (raw % numBlocks);
  const shortLen = Math.floor(raw / numBlocks);
  const blocks: number[][] = [];
  for (let i = 0, k = 0; i < numBlocks; i++) {
    const dat = Array.from(data.slice(k, k + shortLen - eccLen + (i < numShort ? 0 : 1)));
    k += dat.length;
    const ec = Array.from(reedSolomonRemainder(dat, eccLen));
    if (i < numShort) dat.push(0);
    blocks.push(dat.concat(ec));
  }
  const out: number[] = [];
  for (let i = 0; i < blocks[0].length; i++) {
    for (let j = 0; j < blocks.length; j++) {
      if (i !== shortLen - eccLen || j >= numShort) out.push(blocks[j][i]);
    }
  }
  return Uint8Array.from(out);
}

/* ── matrix construction ────────────────────────────────────────────────── */

class Builder {
  readonly size: number;
  readonly modules: boolean[][];
  readonly isFn: boolean[][];

  constructor(readonly version: number) {
    this.size = qrSize(version);
    this.modules = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.isFn = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }

  private setFn(x: number, y: number, dark: boolean): void {
    this.modules[y][x] = dark;
    this.isFn[y][x] = true;
  }

  drawFunctionPatterns(ecc: QrEcc): void {
    const s = this.size;
    for (let i = 0; i < s; i++) {
      this.setFn(6, i, i % 2 === 0);
      this.setFn(i, 6, i % 2 === 0);
    }
    this.drawFinder(3, 3);
    this.drawFinder(s - 4, 3);
    this.drawFinder(3, s - 4);
    const pos = alignmentPositions(this.version);
    const last = pos.length - 1;
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) this.setFn(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
    this.drawFormat(ecc, 0); // reserve; redrawn with the real mask later
    this.drawVersion();
  }

  private drawFinder(cx: number, cy: number): void {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= this.size || y >= this.size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        this.setFn(x, y, d !== 2 && d !== 4);
      }
    }
  }

  drawFormat(ecc: QrEcc, mask: number): void {
    const bits = formatInfoBits(ecc, mask);
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    const s = this.size;
    for (let i = 0; i <= 5; i++) this.setFn(8, i, bit(i));
    this.setFn(8, 7, bit(6));
    this.setFn(8, 8, bit(7));
    this.setFn(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.setFn(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) this.setFn(s - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.setFn(8, s - 15 + i, bit(i));
    this.setFn(8, s - 8, true); // dark module
  }

  private drawVersion(): void {
    if (this.version < 7) return;
    const bits = versionInfoBits(this.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.setFn(a, b, dark);
      this.setFn(b, a, dark);
    }
  }

  /** Zigzag placement, two columns at a time from the bottom-right, skipping the vertical timing column. */
  drawCodewords(data: Uint8Array): void {
    let i = 0;
    const s = this.size;
    for (let right = s - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < s; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? s - 1 - vert : vert;
          if (!this.isFn[y][x] && i < data.length * 8) {
            this.modules[y][x] = ((data[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
            i++;
          }
        }
      }
    }
  }

  applyMask(mask: number): void {
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        if (!this.isFn[y][x] && maskBit(mask, x, y)) this.modules[y][x] = !this.modules[y][x];
      }
    }
  }
}

/** Which modules are function patterns (finder, timing, alignment, format, version) for a version. */
export function functionModules(version: number): boolean[][] {
  const b = new Builder(version);
  b.drawFunctionPatterns("M");
  return b.isFn.map((row) => row.slice());
}

export function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: throw new Error(`invalid mask ${mask}`);
  }
}

/* ── penalty (ISO 18004 §7.8.3) ─────────────────────────────────────────── */

const FINDER_LIKE = [true, false, true, true, true, false, true];

export function penaltyScore(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  const at = (x: number, y: number, horizontal: boolean) => (horizontal ? m[y][x] : m[x][y]);
  for (const horizontal of [true, false]) {
    for (let line = 0; line < n; line++) {
      // N1: runs of 5+ same-colour modules.
      let run = 1;
      for (let i = 1; i < n; i++) {
        if (at(i, line, horizontal) === at(i - 1, line, horizontal)) run++;
        else {
          if (run >= 5) score += 3 + (run - 5);
          run = 1;
        }
      }
      if (run >= 5) score += 3 + (run - 5);
      // N3: 1:1:3:1:1 finder-like pattern with 4 light modules on one side (light outside the symbol counts).
      for (let i = 0; i + 7 <= n; i++) {
        let match = true;
        for (let k = 0; k < 7 && match; k++) if (at(i + k, line, horizontal) !== FINDER_LIKE[k]) match = false;
        if (!match) continue;
        const lightRun = (from: number, step: number) => {
          for (let k = 0; k < 4; k++) {
            const p = from + k * step;
            if (p >= 0 && p < n && at(p, line, horizontal)) return false;
          }
          return true;
        };
        if (lightRun(i - 1, -1) || lightRun(i + 7, 1)) score += 40;
      }
    }
  }
  // N2: 2×2 blocks of one colour.
  for (let y = 0; y + 1 < n; y++) {
    for (let x = 0; x + 1 < n; x++) {
      const c = m[y][x];
      if (c === m[y][x + 1] && c === m[y + 1][x] && c === m[y + 1][x + 1]) score += 3;
    }
  }
  // N4: dark-module balance.
  let dark = 0;
  for (const row of m) for (const v of row) if (v) dark++;
  const total = n * n;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  score += Math.max(0, k) * 10;
  return score;
}

/* ── public API ─────────────────────────────────────────────────────────── */

/** Pick the smallest version that fits. Throws when the payload exceeds maxVersion. */
export function chooseVersion(byteLength: number, ecc: QrEcc, minVersion = 1, maxVersion = QR_MAX_VERSION): number {
  const lo = Math.max(1, Math.min(QR_MAX_VERSION, Math.floor(minVersion)));
  const hi = Math.max(lo, Math.min(QR_MAX_VERSION, Math.floor(maxVersion)));
  for (let v = lo; v <= hi; v++) if (byteLength <= byteCapacity(v, ecc)) return v;
  throw new Error(`QR payload of ${byteLength} bytes is too long (max ${byteCapacity(hi, ecc)} bytes at version ${hi}-${ecc})`);
}

/** Build the symbol from final (interleaved) codewords. Exposed for placement tests. */
export function buildMatrix(codewords: Uint8Array, version: number, ecc: QrEcc, mask?: number): QrMatrix {
  const run = (mk: number) => {
    const b = new Builder(version);
    b.drawFunctionPatterns(ecc);
    b.drawCodewords(codewords);
    b.applyMask(mk);
    b.drawFormat(ecc, mk);
    return b;
  };
  let best: Builder | null = null;
  let bestMask = 0;
  if (mask !== undefined) {
    if (!Number.isInteger(mask) || mask < 0 || mask > 7) throw new Error(`invalid mask ${mask}`);
    best = run(mask);
    bestMask = mask;
  } else {
    let bestScore = Infinity;
    for (let mk = 0; mk < 8; mk++) {
      const b = run(mk);
      const s = penaltyScore(b.modules);
      if (s < bestScore) {
        bestScore = s;
        best = b;
        bestMask = mk;
      }
    }
  }
  const b = best as Builder;
  return { size: b.size, version, ecc, mask: bestMask, modules: b.modules };
}

export function encodeQr(data: string | Uint8Array, opts: QrOptions = {}): QrMatrix {
  const ecc = opts.ecc ?? "M";
  const bytes = toBytes(data);
  const version = chooseVersion(bytes.length, ecc, opts.minVersion, opts.maxVersion);
  const codewords = interleaveWithEcc(encodeDataCodewords(bytes, version, ecc), version, ecc);
  return buildMatrix(codewords, version, ecc, opts.mask);
}

/** SVG path data: one `M x y h w v1 h-w z` rectangle per horizontal run of dark modules, offset by `margin`. */
export function qrToPath(m: QrMatrix, margin = 4): string {
  const parts: string[] = [];
  for (let y = 0; y < m.size; y++) {
    let x = 0;
    while (x < m.size) {
      if (!m.modules[y][x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < m.size && m.modules[y][x]) x++;
      parts.push(`M${start + margin} ${y + margin}h${x - start}v1h-${x - start}z`);
    }
  }
  return parts.join("");
}

export interface SvgOptions {
  /** Rendered pixels per module (sets width/height; the viewBox stays in modules). */
  scale?: number;
  margin?: number;
  dark?: string;
  light?: string;
  /** Accessible name; defaults to "QR code". */
  title?: string;
}

const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|currentColor)$/;

export function qrToSvg(m: QrMatrix, opts: SvgOptions = {}): string {
  const margin = Math.max(0, Math.floor(opts.margin ?? 4));
  const scale = Math.max(1, Math.floor(opts.scale ?? 4));
  const dim = m.size + margin * 2;
  const dark = opts.dark && COLOR_RE.test(opts.dark) ? opts.dark : "#000";
  const light = opts.light && COLOR_RE.test(opts.light) ? opts.light : "#fff";
  const title = (opts.title ?? "QR code").replace(/[<>&"']/g, "");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim * scale}" height="${dim * scale}" role="img" aria-label="${title}" shape-rendering="crispEdges">` +
    `<rect width="${dim}" height="${dim}" fill="${light}"/><path d="${qrToPath(m, margin)}" fill="${dark}"/></svg>`
  );
}
