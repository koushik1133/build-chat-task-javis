"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-render the server page every few seconds while payment is pending (stops after ~5 minutes). */
export function PendingRefresh() {
  const router = useRouter();
  useEffect(() => {
    let n = 0;
    const id = window.setInterval(() => {
      n++;
      if (n > 60) window.clearInterval(id);
      else router.refresh();
    }, 5000);
    return () => window.clearInterval(id);
  }, [router]);
  return <p className="mt-3 text-xs text-muted-foreground" aria-live="polite">This page updates automatically.</p>;
}
