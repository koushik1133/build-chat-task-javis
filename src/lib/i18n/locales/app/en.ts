/**
 * App-side strings beyond the core catalog: page titles/descriptions (`page.*`) and shared UI kit (`ui.*`).
 *
 * English is the source of truth, assembled from the fragments in `./source`.
 * Other locales (`./<locale>.ts`) are `Partial` — a missing key falls back to English.
 */
import { pages } from "./source/pages";
import { ui } from "./source/ui";

export const en = { ...pages, ...ui } as const;

type Key = keyof typeof en;
/** Extra CLDR plural forms a locale may define for any `<base>.other` key (ar uses zero/two/few/many). */
type PluralExtra<K> = K extends `${infer B}.other` ? `${B}.${"zero" | "two" | "few" | "many"}` : never;
export type AppMessages = Record<Key | PluralExtra<Key>, string>;
