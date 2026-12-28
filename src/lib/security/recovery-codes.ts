import { createHash, randomBytes } from "crypto";

/** Single use recovery codes. 80 bits each, so a plain (user-bound) SHA-256 is enough at rest. */
export const RECOVERY_CODE_COUNT = 10;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 symbols, no I/O/0/1

export function generateRecoveryCode(): string {
  const bytes = randomBytes(16);
  let s = "";
  for (const b of bytes) s += ALPHABET[b & 31];
  return (s.match(/.{4}/g) as string[]).join("-");
}

export function generateRecoveryCodes(n = RECOVERY_CODE_COUNT): string[] {
  const out = new Set<string>();
  while (out.size < n) out.add(generateRecoveryCode());
  return [...out];
}

/** Canonical 16 character form, or null when it cannot be a code. */
export function normaliseRecoveryCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return s.length === 16 && [...s].every((c) => ALPHABET.includes(c)) ? s : null;
}

export function hashRecoveryCode(userId: string, code: string): string {
  return createHash("sha256").update(`recovery:${userId}:${normaliseRecoveryCode(code) ?? ""}`).digest("hex");
}
