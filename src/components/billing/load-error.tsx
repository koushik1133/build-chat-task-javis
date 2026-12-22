"use client";

import { Lock } from "lucide-react";
import { Empty, ErrorState } from "@/components/ui/feedback";

/** The server's wording when the signed-in role may not open an area. */
export function isNoAccess(message: string): boolean {
  return /^Your role \([^)]*\) cannot /.test(message);
}

/**
 * A page that could not load. A refusal because of the person's role is not something trying again can fix, so it is
 * explained instead of being offered a retry.
 */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  if (!isNoAccess(message)) return <ErrorState message={message} onRetry={onRetry} />;
  return <Empty icon={<Lock className="h-5 w-5" aria-hidden />} title="You do not have access to this page" text={`${message} Ask the workspace owner or an admin if you need it.`} />;
}
