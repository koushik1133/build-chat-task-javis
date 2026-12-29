/**
 * Strings for things we send or print: emails/SMS (`email.*`) and PDFs (`pdf.*`).
 *
 * English is the source of truth, assembled from the fragments in `./source`.
 * Other locales (`./<locale>.ts`) are `Partial` — a missing key falls back to English.
 */
import { email } from "./source/email";
import { moments } from "./source/moments";
import { notify } from "./source/notify";
import { pdf } from "./source/pdf";
import { visits } from "./source/visits";
import { securityMail } from "./source/security";
import { payflexMail } from "./source/payflex";
import { classpayMail } from "./source/classpay";
import { repeatMail } from "./source/repeat";
import { followupMail } from "./source/followups";

export const en = { ...email, ...moments, ...visits, ...notify, ...pdf, ...payflexMail, ...securityMail, ...classpayMail, ...repeatMail, ...followupMail } as const;

type Key = keyof typeof en;
/** Extra CLDR plural forms a locale may define for any `<base>.other` key (ar uses zero/two/few/many). */
type PluralExtra<K> = K extends `${infer B}.other` ? `${B}.${"zero" | "two" | "few" | "many"}` : never;
export type DocsMessages = Record<Key | PluralExtra<Key>, string>;
