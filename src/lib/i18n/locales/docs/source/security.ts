/** English source strings — `docs` catalog, `security` fragment: account security emails (src/lib/security/emails.ts). */
export const securityMail = {
  "email.security.wrap": "Hi,\n\n{message}\n\nAccount: {email}\n\nIf this was not you, change your password and sign out everywhere: {url}",
  "email.security.newDevice.subject": "New sign in to your account",
  "email.security.newDevice.body": "Someone signed in to your account from a device we have not seen before: {device} (network {network}).",
  "email.security.code.subject": "{code} is your confirmation code",
  "email.security.code.body": "Your confirmation code is {code}. It works once and expires in 10 minutes. Do not share it with anyone.",
  "email.security.twoStepOn.subject": "Two step sign in is on",
  "email.security.twoStepOn.body": "Two step sign in was turned on for your account.",
  "email.security.twoStepOff.subject": "Two step sign in was removed",
  "email.security.twoStepOff.body": "An authenticator was removed from your account.",
  "email.security.recoveryUsed.subject": "A recovery code was used",
  "email.security.recoveryUsed.body": "A recovery code was used on your account. Unused codes left: {left}.",
  "email.security.codesReplaced.subject": "Your recovery codes were replaced",
  "email.security.codesReplaced.body": "New recovery codes were created for your account. The old ones no longer work.",
  "email.security.resetRequested.subject": "You asked for a two step sign in reset",
  "email.security.resetRequested.body": "A reset of your two step sign in was requested from {workspace}. An administrator there can now remove your authenticator. The request ends after 24 hours.",
  "email.security.resetDone.subject": "Your two step sign in was reset",
  "email.security.resetDone.body": "An administrator of {workspace} reset your two step sign in. All your devices were signed out. Set it up again the next time you sign in.",
  "email.security.signedOutAll.subject": "You were signed out everywhere",
  "email.security.signedOutAll.body": "Your account was signed out on your other devices.",
  "email.security.ownerTransferred.subject": "Ownership of {workspace} changed",
  "email.security.ownerTransferred.body": "Ownership of {workspace} was transferred to {member}.",
} as const;

export type SecurityMailTranslations = Record<keyof typeof securityMail, string>;
