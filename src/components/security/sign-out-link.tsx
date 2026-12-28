"use client";

/** Signs out and returns to the sign in page, whatever state the session is in. */
export function SignOutLink({ className }: { className?: string }) {
  return (
    <button
      type="button"
      className={className}
      onClick={() => void fetch("/api/auth/signout", { method: "POST" }).finally(() => window.location.assign("/login?signed_out=1"))}
    >
      Sign out
    </button>
  );
}
