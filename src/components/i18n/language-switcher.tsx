"use client";

import { useId, useState } from "react";
import { Globe2 } from "lucide-react";
import { LOCALES, LOCALE_LABELS, isLocale, type Locale } from "@/lib/i18n/core";
import { useLocale, useT } from "./provider";

/**
 * Compact language picker for public layouts. Persists the choice in the
 * `kh_locale` cookie (via POST /api/me/locale, one year) and reloads the current URL with `?lang=`
 * so the server re-renders in the chosen language and direction.
 */
export function LanguageSwitcher({ className = "" }: { className?: string }) {
  const current = useLocale();
  const t = useT();
  const id = useId();
  const [value, setValue] = useState<Locale>(current);

  function change(next: string) {
    if (!isLocale(next)) return;
    setValue(next);
    const go = () => {
      const url = new URL(window.location.href);
      url.searchParams.set("lang", next);
      window.location.assign(url.toString());
    };
    // The cookie is httpOnly, so it is written by the server; `?lang=` covers this view if that fails.
    fetch("/api/me/locale", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ locale: next }),
      keepalive: true,
    })
      .catch(() => undefined)
      .then(go);
  }

  return (
    <div className={`inline-flex items-center gap-1.5 text-xs text-muted-foreground ${className}`}>
      <Globe2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <label htmlFor={id} className="sr-only">
        {t("public.common.language")}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => change(e.target.value)}
        className="min-h-[32px] max-w-[9.5rem] rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {LOCALES.map((l) => (
          <option key={l} value={l} lang={l}>
            {LOCALE_LABELS[l]}
          </option>
        ))}
      </select>
    </div>
  );
}
