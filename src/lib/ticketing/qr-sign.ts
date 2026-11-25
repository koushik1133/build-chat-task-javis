import { createHash, createHmac, timingSafeEqual } from "crypto";
import { normaliseTicketCode } from "./pure";

/**
 * Signed QR payloads for tickets: `KHT1.<code>.<sig>` where sig is the first
 * 96 bits of HMAC-SHA256(key, "kht1|<code>") in base64url. The door scanner
 * verifies the signature before any lookup, so a guessed or forged code from
 * a camera never reaches the database as a valid ticket. Typed codes (manual
 * search) skip the signature and are matched within the event only.
 *
 * Key: TICKETING_QR_SECRET; otherwise derived from CREDENTIAL_ENCRYPTION_KEY or
 * CRON_SECRET (domain-separated); a fixed dev key outside production.
 */

const PREFIX = "KHT1";

function signingKey(): Buffer {
  const dedicated = process.env.TICKETING_QR_SECRET?.trim();
  if (dedicated) return createHash("sha256").update(`ticketing-qr:${dedicated}`).digest();
  const derived = process.env.CREDENTIAL_ENCRYPTION_KEY?.trim() || process.env.CRON_SECRET?.trim();
  if (derived) return createHash("sha256").update(`ticketing-qr-derived:${derived}`).digest();
  if (process.env.NODE_ENV === "production") throw new Error("TICKETING_QR_SECRET (or CREDENTIAL_ENCRYPTION_KEY) is required to sign tickets");
  return createHash("sha256").update("ticketing-qr:dev-insecure").digest();
}

function mac(code: string): Buffer {
  return createHmac("sha256", signingKey()).update(`kht1|${code}`).digest().subarray(0, 12);
}

export function signTicketPayload(code: string): string {
  return `${PREFIX}.${code}.${mac(code).toString("base64url")}`;
}

export type ParsedScan = { kind: "qr"; code: string } | { kind: "typed"; code: string } | { kind: "forged" } | { kind: "malformed" };

/** Classify what the scanner (or a person typing) sent. */
export function parseScan(raw: string): ParsedScan {
  const s = raw.trim();
  if (s.startsWith(`${PREFIX}.`)) {
    const parts = s.split(".");
    if (parts.length !== 3 || !/^[0-9A-Z]{10}$/.test(parts[1]) || !/^[A-Za-z0-9_-]{16}$/.test(parts[2])) return { kind: "malformed" };
    let given: Buffer;
    try {
      given = Buffer.from(parts[2], "base64url");
    } catch {
      return { kind: "malformed" };
    }
    const expected = mac(parts[1]);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { kind: "forged" };
    return { kind: "qr", code: parts[1] };
  }
  const code = normaliseTicketCode(s);
  if (!/^[0-9A-Z]{10}$/.test(code)) return { kind: "malformed" };
  return { kind: "typed", code };
}
