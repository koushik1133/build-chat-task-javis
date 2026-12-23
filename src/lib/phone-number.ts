/** One shape for a phone number: "+" and digits. Null when the text is not a phone number. */
export function normalisePhoneNumber(value: string | null | undefined): string | null {
  const bare = (value ?? "").trim().replace(/^whatsapp:/i, "").replace(/[\s().-]+/g, "");
  return /^\+?\d{6,15}$/.test(bare) ? `+${bare.replace(/^\+/, "")}` : null;
}

export function samePhoneNumber(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalisePhoneNumber(a);
  return x !== null && x === normalisePhoneNumber(b);
}

/** The stored number reduced to its digits, in SQL, so rows saved before numbers were tidied still match. */
export const PHONE_DIGITS_SQL = `translate(replace(twilio_from_number, 'whatsapp:', ''), ' ().-+', '')`;
