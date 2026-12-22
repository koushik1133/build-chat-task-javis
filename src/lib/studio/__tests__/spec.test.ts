import { describe, expect, it } from "vitest";
import { ART_DIRECTION_IDS, parseStoredSpec, SECTION_CATALOG, SECTION_TYPES, SiteSpecSchema, variantsOf } from "../spec";
import { contrast, derivePalette, FONT_PAIRINGS, fontsHref, paletteProblems } from "../theme";
import { escapeHtml, PREVIEW_SANDBOX_SCRIPTS, PREVIEW_SANDBOX_STATIC, publicSiteHeaders, safeImageSrc, safeUrl, STORAGE_SHIM_ID, withStorageShim } from "../safety";
import { composeSpec } from "../compose";
import { emptyBusinessData } from "../data-types";
import { ART_DIRECTIONS } from "../art-direction";

const base = () => composeSpec(emptyBusinessData({ name: "Acme" }));

describe("palette", () => {
  it("is readable for any brand colour, light or dark", () => {
    const seeds = ["#000000", "#ffffff", "#ffff00", "#00ff00", "#777777", "#ff0000", "#0000ff", "#f97316", "#c3ee36", "#7f7f80"];
    for (const primary of seeds) {
      for (const accent of seeds) {
        for (const mode of ["light", "dark"] as const) {
          expect(paletteProblems(derivePalette({ primary, accent, mode }))).toEqual([]);
          expect(paletteProblems(derivePalette({ primary, accent, mode, background: accent }))).toEqual([]);
        }
      }
    }
  });

  it("ignores a background that does not suit the mode and junk colours", () => {
    const p = derivePalette({ primary: "red;}</style>", background: "#000000", mode: "light" });
    expect(contrast(p.background, "#000000")).toBeGreaterThan(14);
    expect(Object.values(p).every((v) => /^#[0-9a-f]{6}$/.test(v))).toBe(true);
  });
});

describe("spec validation", () => {
  it("accepts what the composer builds and round-trips through storage", () => {
    expect(parseStoredSpec(JSON.stringify(base()))).toEqual(base());
  });

  it("returns null for missing, broken or foreign stored values", () => {
    for (const raw of [null, "", "{", "{}", JSON.stringify({ ...base(), version: 2 }), JSON.stringify({ ...base(), css: "x" })]) {
      expect(parseStoredSpec(raw)).toBeNull();
    }
  });

  const withSection = (patch: Record<string, unknown>) => {
    const spec = base();
    Object.assign(spec.pages[0].sections[0], patch);
    return SiteSpecSchema.safeParse(spec).success;
  };

  it("rejects a layout the section does not have, and data a section cannot show", () => {
    expect(withSection({ variant: "cover" })).toBe(true);
    expect(withSection({ variant: "price-list" })).toBe(false);
    expect(withSection({ source: "business" })).toBe(false);
    expect(withSection({ data: "products" })).toBe(false);
  });

  it("rejects unsafe links and images", () => {
    expect(withSection({ actions: [{ kind: "url", url: "javascript:alert(1)", label: "x" }] })).toBe(false);
    expect(withSection({ actions: [{ kind: "url", url: "https://example.com", label: "x" }] })).toBe(true);
    expect(withSection({ image: "data:image/svg+xml,<svg onload=alert(1)>" })).toBe(false);
    expect(withSection({ image: "http://example.com/a.png" })).toBe(false);
    expect(withSection({ image: "/api/build/sites" })).toBe(false);
    expect(withSection({ image: "/api/property/photo/1b4e28ba-2fa1-11d2-883f-0016d3cca427" })).toBe(true);
  });

  it("rejects unreadable colours and duplicate section ids", () => {
    const spec = base();
    spec.brand.palette.text = spec.brand.palette.background;
    expect(SiteSpecSchema.safeParse(spec).success).toBe(false);
    const dup = base();
    dup.pages[0].sections.push({ ...dup.pages[0].sections[0] });
    expect(SiteSpecSchema.safeParse(dup).success).toBe(false);
  });

  it("a form always asks for a name and a way to reply", () => {
    const spec = base();
    spec.form.fields = ["name", "message"];
    expect(SiteSpecSchema.safeParse(spec).success).toBe(false);
  });
});

describe("catalogues", () => {
  it("every section type has at least two layouts", () => {
    for (const type of SECTION_TYPES) expect(variantsOf(type).length, type).toBeGreaterThanOrEqual(2);
    expect(SECTION_CATALOG.hero.variants).toHaveProperty("split");
  });

  it("every art direction names real layouts and a real font pairing", () => {
    for (const id of ART_DIRECTION_IDS) {
      const d = ART_DIRECTIONS[id];
      expect(d.id).toBe(id);
      expect(FONT_PAIRINGS[d.fonts]).toBeDefined();
      for (const [type, variant] of Object.entries(d.variants)) expect(variantsOf(type as never), `${id} ${type}`).toContain(variant);
      for (const type of d.order) expect(SECTION_TYPES).toContain(type);
      expect(d.order[0]).toBe("hero");
      expect(d.order.at(-1)).toBe("contact");
    }
    expect(fontsHref("manrope")).toContain("family=Manrope:wght@400;500;600;700;800&");
    expect(fontsHref("cormorant-jost").match(/family=/g)).toHaveLength(2);
    expect(fontsHref("archivo").startsWith("https://fonts.googleapis.com/css2?family=Archivo")).toBe(true);
  });

  it("the main kinds of business differ in structure, not only colour", () => {
    const picks = ["salon", "restaurant", "trades", "education", "nonprofit", "consultant"] as const;
    const shape = (id: (typeof picks)[number]) => {
      const d = ART_DIRECTIONS[id];
      return [d.fonts, d.variants.hero, d.order.slice(1, 4).join(), d.ornament].join("|");
    };
    expect(new Set(picks.map(shape)).size).toBe(picks.length);
    expect(new Set(picks.map((id) => ART_DIRECTIONS[id].fonts)).size).toBe(picks.length);
  });
});

describe("safety", () => {
  it("adds the storage stand-in ahead of a legacy page's own scripts", () => {
    const out = withStorageShim("<!doctype html><html><head><script>a()</script></head></html>");
    expect(out.indexOf(STORAGE_SHIM_ID)).toBeGreaterThan(out.indexOf("<head>"));
    expect(out.indexOf(STORAGE_SHIM_ID)).toBeLessThan(out.indexOf("a()"));
    expect(withStorageShim("<!doctype html><p>x</p>").startsWith("<!doctype html><script")).toBe(true);
  });

  it("escapes markup", () => {
    expect(escapeHtml(`<img src=x onerror="a('&')">`)).toBe("&lt;img src=x onerror=&quot;a(&#39;&amp;&#39;)&quot;&gt;");
    expect(escapeHtml(null)).toBe("");
  });

  it("allow-lists link schemes", () => {
    for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)", "data:text/html,x", "vbscript:x", "//evil.test", "/home", "https://u:p@evil.test", 'https://a.test/"onmouseover=1', "file:///etc/passwd", ""]) {
      expect(safeUrl(bad), bad).toBeNull();
    }
    for (const good of ["https://a.test/b?c=1&d=2", "http://a.test", "mailto:hi@a.test", "tel:+441234567890"]) expect(safeUrl(good)).toBe(good);
  });

  it("only allows https images or the app's public image routes", () => {
    expect(safeImageSrc("https://cdn.test/a.jpg")).toBeTruthy();
    expect(safeImageSrc("/api/shop/my-shop/image/abcdefgh-1234")).toBeTruthy();
    for (const bad of ["/api/shop/../me", "/api/leads/x", "http://cdn.test/a.jpg", "mailto:a@b.co"]) expect(safeImageSrc(bad), bad).toBeNull();
  });

  it("never lets framed or hosted site HTML share the app's origin", () => {
    for (const s of [PREVIEW_SANDBOX_STATIC, PREVIEW_SANDBOX_SCRIPTS]) expect(s).not.toContain("allow-same-origin");
    for (const scripts of [false, true]) {
      const csp = publicSiteHeaders("https://app.test/x", { scripts })["Content-Security-Policy"];
      expect(csp.startsWith("sandbox ")).toBe(true);
      expect(csp).not.toContain("allow-same-origin");
      expect(csp).toContain("form-action https://app.test;");
      expect(csp.includes("allow-scripts")).toBe(scripts);
    }
    expect(publicSiteHeaders("https://app.test", { scripts: false })["Content-Security-Policy"]).toContain("script-src 'none'");
  });
});
