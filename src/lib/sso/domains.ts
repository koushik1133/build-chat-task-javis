import type { Scope } from "@/lib/auth/scope";

/**
 * SSO domain claims. Whoever proves `acme.com` decides where every `@acme.com`
 * login is sent by /api/auth/sso. Proof is the DNS record; until it is found a
 * claim is only a request and holds nothing back from other workspaces. Making
 * one needs the caller's own sign-in email to be on the domain: invited
 * addresses are typed by the inviter and prove nothing. Public mailbox
 * providers can never be claimed.
 */

export const PUBLIC_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de",
  "mail.com", "zoho.com", "yandex.com", "yandex.ru", "fastmail.com", "hey.com",
]);

export function emailDomain(email: string | null | undefined): string | null {
  const at = (email ?? "").trim().toLowerCase().lastIndexOf("@");
  if (at < 0) return null;
  const d = (email ?? "").trim().toLowerCase().slice(at + 1);
  return d || null;
}

export function isPublicMailDomain(domain: string): boolean {
  return PUBLIC_MAIL_DOMAINS.has(domain.trim().toLowerCase());
}

/** True when the signed-in person may ask for `domain` (see module doc). */
export function canClaimSsoDomain(scope: Pick<Scope, "email">, domain: string): boolean {
  const wanted = domain.trim().toLowerCase();
  if (!wanted || isPublicMailDomain(wanted)) return false;
  return emailDomain(scope.email) === wanted;
}
