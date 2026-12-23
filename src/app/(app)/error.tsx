"use client";

import { useEffect } from "react";
import { ErrorBoundaryView } from "@/components/errors/error-boundary-view";
import { checkStillSignedIn } from "@/lib/nav/signed-out";

/** In-app error boundary: keeps the sidebar/layout, replaces only the page body. */
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const route = typeof window !== "undefined" ? window.location.pathname : "/app";
  // A page can fail only because this device was signed out elsewhere: then it belongs at sign in, not here.
  useEffect(() => void checkStillSignedIn(), [error]);
  return <ErrorBoundaryView error={error} reset={reset} route={route} title="This page could not load" />;
}
