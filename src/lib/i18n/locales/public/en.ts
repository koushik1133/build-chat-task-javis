/**
 * Customer-facing strings (`public.*`): public pages, portal, booking, storefront, widget.
 *
 * English is the source of truth, assembled from the fragments in `./source`.
 * Other locales (`./<locale>.ts`) are `Partial` — a missing key falls back to English.
 */
import { common } from "./source/common";
import { chrome } from "./source/chrome";
import { documents } from "./source/documents";
import { portal } from "./source/portal";
import { booking } from "./source/booking";
import { engage } from "./source/engage";
import { shop } from "./source/shop";
import { crew } from "./source/crew";
import { widget } from "./source/widget";
import { scheduling } from "./source/scheduling";

export const en = { ...common, ...chrome, ...documents, ...portal, ...booking, ...engage, ...shop, ...crew, ...widget, ...scheduling } as const;

type Key = keyof typeof en;
/** Extra CLDR plural forms a locale may define for any `<base>.other` key (ar uses zero/two/few/many). */
type PluralExtra<K> = K extends `${infer B}.other` ? `${B}.${"zero" | "two" | "few" | "many"}` : never;
export type PublicMessages = Record<Key | PluralExtra<Key>, string>;
