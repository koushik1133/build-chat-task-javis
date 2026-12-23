/**
 * What the sign-in page may say because of its address. The address carries a short code and the words are ours:
 * text taken from a link would let anyone write a message in the product's own error box.
 */
const MESSAGES = {
  link_expired: "That sign-in link has expired or was already used. Please sign in again.",
  same_browser: "Open the sign-in link in the same browser you asked for it from, or sign in with your password.",
  signin_failed: "We could not sign you in. Please try again.",
} as const;

export type SignInErrorCode = keyof typeof MESSAGES;

export function signInErrorCode(providerMessage: string): SignInErrorCode {
  if (/code verifier/i.test(providerMessage)) return "same_browser";
  return /expired|invalid|already used|not found/i.test(providerMessage) ? "link_expired" : "signin_failed";
}

export function signInErrorMessage(code: string | null): string | null {
  if (!code || code === "missing_code") return null;
  return Object.prototype.hasOwnProperty.call(MESSAGES, code) ? MESSAGES[code as SignInErrorCode] : MESSAGES.signin_failed;
}
