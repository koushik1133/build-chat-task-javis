import { code128B, code128Encodable } from "@/lib/assets/pure";

/**
 * Bars for product labels. A 13-digit number with a right check digit is drawn as EAN-13, everything else as Code 128.
 * Both give module widths alternating bar, space, bar…, without the quiet zones.
 */

export const BARCODE_MAX = 48;

const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];
const flip = (s: string) => [...s].map((b) => (b === "0" ? "1" : "0")).join("");
const reverse = (s: string) => [...s].reverse().join("");

/** Check digit of the first 12 digits. */
export function ean13Check(digits: string): number {
  const sum = [...digits.slice(0, 12)].reduce((n, d, i) => n + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10;
}

export function isEan13(value: string): boolean {
  return /^[0-9]{13}$/.test(value) && ean13Check(value) === Number(value[12]);
}

/** The 95 modules of an EAN-13, "1" for a bar. */
export function ean13Modules(value: string): string {
  if (!isEan13(value)) throw new Error("Not a valid 13-digit barcode number");
  const parity = PARITY[Number(value[0])];
  const left = [...value.slice(1, 7)].map((d, i) => (parity[i] === "L" ? L[Number(d)] : reverse(flip(L[Number(d)])))).join("");
  const right = [...value.slice(7)].map((d) => flip(L[Number(d)])).join("");
  return `101${left}01010${right}101`;
}

const runs = (bits: string): number[] => (bits.match(/1+|0+/g) ?? []).map((r) => r.length);

export interface Bars {
  kind: "ean13" | "code128";
  widths: number[];
  /** Modules in all, without the quiet zones. */
  modules: number;
  /** Blank modules a scanner needs on each side. */
  quiet: number;
}

/** Why a value cannot be drawn, in plain words, or null when it can. */
export function barcodeProblem(value: string): string | null {
  if (!value) return "has no barcode or SKU";
  if (value.length > BARCODE_MAX) return `has a code longer than ${BARCODE_MAX} characters, which is too long to print as a barcode`;
  if (!code128Encodable(value)) return "has a code with letters or symbols a barcode cannot hold. Use plain letters A to Z, digits and common symbols";
  return null;
}

export function encodeBarcode(value: string): Bars {
  const problem = barcodeProblem(value);
  if (problem) throw new Error(`This item ${problem}.`);
  const ean = isEan13(value);
  const widths = ean ? runs(ean13Modules(value)) : code128B(value);
  return { kind: ean ? "ean13" : "code128", widths, modules: widths.reduce((n, w) => n + w, 0), quiet: ean ? 11 : 10 };
}
