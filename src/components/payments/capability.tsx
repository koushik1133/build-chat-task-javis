"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Banner } from "@/components/ui/feedback";
import type { PaymentCapabilities } from "@/lib/payments/resolve";

export type PaymentNeed = "checkout" | "refund" | "savedMethods";

const WHY: Record<string, string> = {
  not_set_up: "No payment account is connected yet.",
  currency_unsupported: "The connected payment account does not support this currency.",
  saved_methods_inr_only: "Razorpay can only keep cards on file in INR.",
  phone_required: "The customer needs a phone number before a card can be saved.",
};
const WHAT: Record<PaymentNeed, string> = {
  checkout: "Customers cannot pay online.",
  refund: "Payments cannot be refunded from here.",
  savedMethods: "Cards cannot be kept on file, so automatic charges are not offered. Customers pay each one with a link.",
};

/** What the workspace's payment account can do. Null while loading; unknown counts as available so nothing flickers. */
export function usePaymentCapabilities(currency?: string | null): PaymentCapabilities | null {
  const [caps, setCaps] = useState<PaymentCapabilities | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/payments/capabilities${currency ? `?currency=${encodeURIComponent(currency)}` : ""}`, { signal: ctrl.signal, cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ capabilities: PaymentCapabilities }>) : null))
      .then((d) => d && setCaps(d.capabilities))
      .catch(() => undefined);
    return () => ctrl.abort();
  }, [currency]);
  return caps;
}

/** Says plainly why something is not offered. Renders nothing when everything needed works. */
export function PaymentNotice({ needs, caps, className }: { needs: PaymentNeed[]; caps: PaymentCapabilities | null; className?: string }) {
  if (!caps) return null;
  const missing = needs.filter((n) => !caps[n].supported);
  if (missing.length === 0) {
    return caps.mode === "test" ? <Banner tone="warn" className={className}>The connected payment account is in test mode: no money moves. <SettingsLink /></Banner> : null;
  }
  const reason = caps[missing[0]].reason;
  return (
    <Banner tone="info" className={className}>
      {missing.map((n) => WHAT[n]).join(" ")} {reason ? (WHY[reason] ?? "") : ""} <SettingsLink />
    </Banner>
  );
}

function SettingsLink() {
  return <Link href="/settings/payments" className="font-medium underline underline-offset-4">Payment settings</Link>;
}
