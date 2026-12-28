/**
 * Strings for the embeddable website widget (public/kh-widget.js).
 *
 * The script keeps its English literals and swaps them by exact match from a
 * `{ english: localized }` map, so the script stays small and works unchanged
 * when no map is sent (English).
 */
import { EN_ALL, getMessages, intlTag, localeDir, type Dir, type Locale } from "./index";
import { widget } from "./locales/public/source/widget";

export interface WidgetI18n {
  locale: string;
  dir: Dir;
  /** English text → localized text (omitted entries stay English). Empty for English. */
  strings: Record<string, string>;
}

export function widgetStrings(locale: Locale): WidgetI18n {
  const strings: Record<string, string> = {};
  if (locale !== "en") {
    const m = getMessages(locale, "public") as Record<string, string | undefined>;
    for (const key of Object.keys(widget) as Array<keyof typeof widget>) {
      const english = (EN_ALL as Record<string, string>)[key];
      const local = m[key];
      if (local && local !== english) strings[english] = local;
    }
  }
  return { locale: intlTag(locale), dir: localeDir(locale), strings };
}
