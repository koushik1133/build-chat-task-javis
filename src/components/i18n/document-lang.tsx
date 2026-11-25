"use client";

import { useEffect } from "react";

/** Mirrors the workspace language onto <html>, so portalled dialogs and screen readers follow it too. */
export function DocumentLang({ lang, dir }: { lang: string; dir: "ltr" | "rtl" }) {
  useEffect(() => {
    const el = document.documentElement;
    const prev = { lang: el.lang, dir: el.dir };
    el.lang = lang;
    el.dir = dir;
    return () => {
      el.lang = prev.lang;
      el.dir = prev.dir;
    };
  }, [lang, dir]);
  return null;
}
