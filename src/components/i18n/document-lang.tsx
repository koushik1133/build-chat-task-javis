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

/**
 * Same for customer-facing pages, where a page's `<PublicI18n>` may nest inside
 * the layout's. Every instance applies the innermost wrapper, so the order the
 * effects run in does not matter.
 */
export function PublicDocumentLang({ lang, dir }: { lang: string; dir: "ltr" | "rtl" }) {
  useEffect(() => {
    const apply = () => {
      const all = document.querySelectorAll<HTMLElement>("[data-locale]");
      const inner = all[all.length - 1];
      document.documentElement.lang = inner?.lang || lang;
      document.documentElement.dir = inner?.dir || dir;
    };
    apply();
    return () => {
      // The wrapper is detached by now: fall back to whichever one is left (client navigation away).
      if (!document.querySelector("[data-locale]")) {
        document.documentElement.lang = "en";
        document.documentElement.dir = "";
      } else apply();
    };
  }, [lang, dir]);
  return null;
}
