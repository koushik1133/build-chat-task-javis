/**
 * The part of `./items` that screens import. No zod here, so it stays out of browser bundles; `./items` re-exports
 * all of it, so server code is unchanged.
 */
import { fmtMinorMoney } from "./minor";

/** Format minor units for humans (e.g. 123456 USD → "$1,234.56"). */
export function formatMoney(minor: number, currency: string): string {
  return fmtMinorMoney(minor, currency);
}
