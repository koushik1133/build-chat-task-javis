/**
 * Which CSV cells a spreadsheet would run as a formula (pure; shared by every CSV writer that imports it).
 *
 * A cell starting with `=`, `+`, `-`, `@`, TAB or CR is evaluated when the file is opened. Plain numbers, negatives like
 * `-12.50` included, are safe and must stay numbers, or SUM skips them.
 */
const PLAIN_NUMBER = /^-?\d+(?:\.\d+)?$/;
const FORMULA_START = /^[=+\-@\t\r]/;

/** True when a cell would be interpreted as a formula by a spreadsheet. */
export function isFormulaLike(s: string): boolean {
  return FORMULA_START.test(s) && !PLAIN_NUMBER.test(s);
}
