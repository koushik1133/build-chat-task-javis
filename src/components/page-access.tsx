"use client";

import { NoAccess } from "@/components/no-access";
import { pageRule } from "@/lib/nav/page-areas";
import { useShell } from "@/lib/nav/use-shell";

/**
 * A page the signed-in role may not open says so, instead of showing "forbidden" or loading for ever.
 * The routes behind each page do the real checking; this only reads the same answer the menu already uses.
 */
export function PageAccess({ pathname, children }: { pathname: string; children: React.ReactNode }) {
  const { menu } = useShell();
  const rule = pageRule(pathname);
  if (!rule || menu?.can[rule.area] !== false) return <>{children}</>;
  return <NoAccess title={rule.title} />;
}
