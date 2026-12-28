import { existsSync, readFileSync, readdirSync, statSync } from "fs";
import { gzipSync } from "zlib";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { LOCALES, RAW_CATALOGS, localeDir, type Locale } from "@/lib/i18n";
import { PDF_LOCALES } from "@/lib/i18n/pdf";
import { widgetStrings } from "@/lib/i18n/widget";
import { widget } from "@/lib/i18n/locales/public/source/widget";

const ROOT = process.cwd();
const TRANSLATED = LOCALES.filter((l) => l !== "en");
const placeholders = (s: string): string[] => (s.match(/\{\w+\}/g) ?? []).sort();
const wordless = (s: string) => !/\p{L}/u.test(s.replace(/\{\w+\}/g, ""));
const PLURAL = /\.(zero|one|two|few|many|other)$/;

describe("customer-facing translations", () => {
  const groups = ["public", "docs"] as const;

  it.each(TRANSLATED)("%s covers every public and docs key it needs", (locale: Locale) => {
    const cats: ReadonlySet<string> = new Set<string>(new Intl.PluralRules(locale).resolvedOptions().pluralCategories);
    const missing: string[] = [];
    for (const g of groups) {
      const en = RAW_CATALOGS[g].en as Record<string, string>;
      const own = RAW_CATALOGS[g][locale] as Record<string, string | undefined>;
      for (const [k, v] of Object.entries(en)) {
        if (wordless(v)) continue;
        if (k.startsWith("pdf.") && !PDF_LOCALES.includes(locale)) continue;
        const cat = PLURAL.exec(k)?.[1];
        if (cat && cat !== "other" && `${k.replace(PLURAL, "")}.other` in en && !cats.has(cat)) continue;
        if (!own[k]?.trim()) missing.push(k);
      }
    }
    expect(missing).toEqual([]);
  });

  it.each(TRANSLATED)("%s keeps every placeholder and adds no unknown key", (locale: Locale) => {
    const bad: string[] = [];
    for (const g of groups) {
      const en = RAW_CATALOGS[g].en as Record<string, string>;
      for (const [k, v] of Object.entries(RAW_CATALOGS[g][locale] as Record<string, string>)) {
        const source = en[k] ?? en[k.replace(PLURAL, ".other")];
        if (source === undefined) {
          bad.push(`${k}: no English source`);
          continue;
        }
        const want: string[] = placeholders(source);
        const got: string[] = placeholders(v);
        // Singular, dual and zero forms may spell the number out instead of printing it.
        const ok = /\.(zero|one|two)$/.test(k) ? got.every((p) => want.includes(p)) : got.join() === want.join();
        if (!ok) bad.push(`${k}: ${v}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("Arabic defines the dual, few and many forms of every public plural", () => {
    const en = RAW_CATALOGS.public.en as Record<string, string>;
    const ar = RAW_CATALOGS.public.ar as Record<string, string | undefined>;
    const bases = Object.keys(en).filter((k) => k.endsWith(".one")).map((k) => k.slice(0, -4));
    const missing = bases.filter((b) => !ar[`${b}.few`] || !ar[`${b}.many`] || !ar[`${b}.two`]);
    expect(missing).toEqual([]);
  });
});

describe("website widget", () => {
  const script = readFileSync(join(ROOT, "public/kh-widget.js"), "utf8");

  it("every catalog value is a literal in the script (the swap is by exact match)", () => {
    const missing = Object.values(widget).filter((v) => !script.includes(v.replace(/"/g, '\\"')));
    expect(missing).toEqual([]);
  });
  it("applies the direction and language sent by the config endpoint", () => {
    expect(script).toContain("dir: c.dir");
    expect(script).toContain("lang: c.locale");
  });
  it("stays within its size budget", () => {
    expect(Buffer.byteLength(script)).toBeLessThanOrEqual(27_000);
    expect(gzipSync(script).length).toBeLessThanOrEqual(9_000);
  });
  it("sends a full map for every locale but English", () => {
    expect(widgetStrings("en")).toEqual({ locale: "en-US", dir: "ltr", strings: {} });
    for (const l of TRANSLATED) {
      const w = widgetStrings(l);
      expect(w.dir).toBe(localeDir(l));
      expect(Object.keys(w.strings).length, l).toBeGreaterThan(Object.keys(widget).length * 0.85);
    }
  });
});

describe("public layouts", () => {
  const SEGMENTS = ["p", "book", "help", "shop", "join", "track", "s", "u", "m", "reviews", "learn", "give", "events", "tickets", "checkin", "careers"];
  const layoutOf = (seg: string): string | null => {
    const dir = join(ROOT, "src/app", seg);
    const direct = join(dir, "layout.tsx");
    if (existsSync(direct)) return direct;
    const child = readdirSync(dir).find((n) => n.startsWith("[") && statSync(join(dir, n)).isDirectory());
    return child && existsSync(join(dir, child, "layout.tsx")) ? join(dir, child, "layout.tsx") : null;
  };

  it.each(SEGMENTS)("/%s sets lang and dir from the resolved locale and offers the language switcher", (seg) => {
    const file = layoutOf(seg);
    expect(file, `${seg} has a layout`).not.toBeNull();
    const src = readFileSync(file as string, "utf8");
    expect(src).toContain("getLayoutI18n(");
    expect(src).toMatch(/<(PublicI18n|EventsPublicShell)\b[^>]*i18n=\{i18n\}/);
    expect(src).toMatch(/<(LanguageSwitcher|PublicBrandHeader|EventsPublicShell)\b/);
  });

  it("the shared header carries the switcher and the wrapper carries lang/dir", () => {
    expect(readFileSync(join(ROOT, "src/components/branding/public-brand-header.tsx"), "utf8")).toContain("<LanguageSwitcher");
    expect(readFileSync(join(ROOT, "src/components/i18n/public-i18n.tsx"), "utf8")).toContain("{...i18n.langProps}");
    expect(readFileSync(join(ROOT, "src/components/events/public-shell.tsx"), "utf8")).toContain("<PublicI18n i18n={i18n}");
  });
});
