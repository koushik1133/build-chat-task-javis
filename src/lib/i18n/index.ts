/**
 * i18n catalogs — server-side entry point (client components use `./core` and
 * `@/components/i18n/provider`, which never pull every locale into the bundle).
 *
 * Catalog groups (each has one file per locale under `./locales`):
 *   core   `locales/<l>.ts`         nav, common, auth, module labels (app shell)
 *   app    `locales/app/<l>.ts`     page titles/descriptions, shared kit, dashboard
 *   public `locales/public/<l>.ts`  customer-facing pages + widget (`public.*`)
 *   docs   `locales/docs/<l>.ts`    emails/SMS (`email.*`) and PDFs (`pdf.*`)
 *
 * English is the source of truth. es/hi keep strict parity for `core`; every
 * other catalog is a `Partial` merged over English, so a missing key renders
 * the English string instead of breaking the build.
 */
import { en, type MessageKey as CoreKey } from "./locales/en";
import { es } from "./locales/es";
import { hi } from "./locales/hi";
import { fr } from "./locales/fr";
import { de } from "./locales/de";
import { pt } from "./locales/pt";
import { ar } from "./locales/ar";
import { id } from "./locales/id";
import { ja } from "./locales/ja";
import { zh } from "./locales/zh";
import { en as enApp } from "./locales/app/en";
import { es as esApp } from "./locales/app/es";
import { hi as hiApp } from "./locales/app/hi";
import { fr as frApp } from "./locales/app/fr";
import { de as deApp } from "./locales/app/de";
import { pt as ptApp } from "./locales/app/pt";
import { ar as arApp } from "./locales/app/ar";
import { id as idApp } from "./locales/app/id";
import { ja as jaApp } from "./locales/app/ja";
import { zh as zhApp } from "./locales/app/zh";
import { en as enPublic } from "./locales/public/en";
import { es as esPublic } from "./locales/public/es";
import { hi as hiPublic } from "./locales/public/hi";
import { fr as frPublic } from "./locales/public/fr";
import { de as dePublic } from "./locales/public/de";
import { pt as ptPublic } from "./locales/public/pt";
import { ar as arPublic } from "./locales/public/ar";
import { id as idPublic } from "./locales/public/id";
import { ja as jaPublic } from "./locales/public/ja";
import { zh as zhPublic } from "./locales/public/zh";
import { en as enDocs } from "./locales/docs/en";
import { es as esDocs } from "./locales/docs/es";
import { hi as hiDocs } from "./locales/docs/hi";
import { fr as frDocs } from "./locales/docs/fr";
import { de as deDocs } from "./locales/docs/de";
import { pt as ptDocs } from "./locales/docs/pt";
import { ar as arDocs } from "./locales/docs/ar";
import { id as idDocs } from "./locales/docs/id";
import { ja as jaDocs } from "./locales/docs/ja";
import { zh as zhDocs } from "./locales/docs/zh";
import { interpolate, pluralCategory, type Locale, type TVars } from "./core";

export * from "./core";

export type AppKey = keyof typeof enApp;
export type PublicKey = keyof typeof enPublic;
export type DocKey = keyof typeof enDocs;
export type { CoreKey };
export type MessageKey = CoreKey | AppKey | PublicKey | DocKey;
/** A (possibly scoped) catalog. Keys outside the loaded scope fall back to English in `t`. */
export type Messages = Partial<Record<MessageKey, string>>;

export type CatalogScope = "app" | "public" | "docs" | "all";

type Group<K extends string> = Record<Locale, Partial<Record<K, string>>>;

const CORE: Group<CoreKey> = { en, es, hi, fr, de, pt, ar, id, ja, zh };
const APP: Group<AppKey> = { en: enApp, es: esApp, hi: hiApp, fr: frApp, de: deApp, pt: ptApp, ar: arApp, id: idApp, ja: jaApp, zh: zhApp };
const PUBLIC: Group<PublicKey> = { en: enPublic, es: esPublic, hi: hiPublic, fr: frPublic, de: dePublic, pt: ptPublic, ar: arPublic, id: idPublic, ja: jaPublic, zh: zhPublic };
const DOCS: Group<DocKey> = { en: enDocs, es: esDocs, hi: hiDocs, fr: frDocs, de: deDocs, pt: ptDocs, ar: arDocs, id: idDocs, ja: jaDocs, zh: zhDocs };

/** Every English string — the fallback of last resort. */
export const EN_ALL: Record<MessageKey, string> = { ...en, ...enApp, ...enPublic, ...enDocs };

/** Raw (unmerged) per-locale catalogs, for coverage reporting and tests. */
export const RAW_CATALOGS = { core: CORE, app: APP, public: PUBLIC, docs: DOCS } as const;

function commonOnly(m: Partial<Record<CoreKey, string>>): Messages {
  const out: Messages = {};
  for (const k of Object.keys(m) as CoreKey[]) if (k.startsWith("common.")) out[k] = m[k];
  return out;
}

const cache = new Map<string, Messages>();

/**
 * Catalog for a locale and scope, merged over English (missing keys fall back).
 *   "app"    core + app            → the signed-in shell (default)
 *   "public" public + `common.*`   → customer-facing pages
 *   "docs"   emails + PDFs         → server-only renderers
 */
export function getMessages(locale: Locale, scope: CatalogScope = "app"): Messages {
  const id = `${locale}:${scope}`;
  const hit = cache.get(id);
  if (hit) return hit;
  let out: Messages;
  switch (scope) {
    case "app":
      out = { ...en, ...enApp, ...CORE[locale], ...APP[locale] };
      break;
    case "public":
      out = { ...commonOnly(en), ...enPublic, ...commonOnly(CORE[locale]), ...PUBLIC[locale] };
      break;
    case "docs":
      out = { ...enDocs, ...DOCS[locale] };
      break;
    default:
      out = { ...EN_ALL, ...CORE[locale], ...APP[locale], ...PUBLIC[locale], ...DOCS[locale] };
  }
  cache.set(id, out);
  return out;
}

/** Translate `key` using `messages`; falls back to English, then echoes the key so gaps are visible. */
export function t(messages: Messages, key: MessageKey, vars?: TVars): string {
  const raw = messages[key] ?? EN_ALL[key] ?? key;
  return interpolate(raw, vars);
}

/** Bind a catalog once: `const t = makeT(getMessages("es")); t("common.save")`. */
export function makeT(messages: Messages) {
  return (key: MessageKey, vars?: TVars) => t(messages, key, vars);
}

/** Base keys that have plural forms (`<base>.other` exists in English). */
export type PluralKey = MessageKey extends infer K ? (K extends `${infer Base}.other` ? Base : never) : never;

/**
 * Plural-aware translate. Looks up `<key>.<category>` for the locale's CLDR
 * category of `count` (zero/one/two/few/many/other), then `<key>.other`.
 * `{count}` is always available to the template.
 *
 *   tn(messages, "ar", "public.items", 3) → uses "public.items.few"
 */
export function tn(messages: Messages, locale: Locale, key: PluralKey, count: number, vars?: TVars): string {
  const cat = pluralCategory(locale, count);
  const lookup = (m: Messages | Record<string, string>, suffix: string) => (m as Record<string, string | undefined>)[`${key}.${suffix}`];
  // Only trust a category the locale itself defines; an English ".one" must not leak into ja/zh/id.
  const raw =
    lookup(messages, cat) ?? lookup(messages, "other") ?? lookup(EN_ALL, pluralCategory("en", count)) ?? lookup(EN_ALL, "other") ?? key;
  return interpolate(raw, { count, ...vars });
}

export function makeTn(locale: Locale, messages: Messages) {
  return (key: PluralKey, count: number, vars?: TVars) => tn(messages, locale, key, count, vars);
}
