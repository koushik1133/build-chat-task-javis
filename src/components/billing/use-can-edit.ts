"use client";

import { useEffect, useState } from "react";

/**
 * Whether the signed-in person may change things in an area, so view-only roles are not offered buttons that the
 * server will refuse. True until the server says otherwise; the server stays the one that enforces it.
 */
export function useCanEdit(area: string): boolean {
  const [can, setCan] = useState(true);
  useEffect(() => {
    let live = true;
    fetch("/api/me", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((me: { permissions?: Record<string, { edit?: boolean }> } | null) => {
        if (live && me?.permissions?.[area]) setCan(me.permissions[area].edit !== false);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [area]);
  return can;
}
