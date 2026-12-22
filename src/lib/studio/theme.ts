/** Colour, type, shape and spacing choices for Studio sites. Pure and client-safe. */

export interface Palette {
  background: string;
  surface: string;
  text: string;
  muted: string;
  /** Fill colour for buttons and bands; `onPrimary` is the text on it. */
  primary: string;
  onPrimary: string;
  /** The brand colour adjusted to be readable as text on the background and surface. */
  link: string;
  accent: string;
  onAccent: string;
  border: string;
}

export type Mode = "light" | "dark";

export const HEX_RE = /^#[0-9a-f]{6}$/;

export function normaliseHex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let v = value.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(v)) v = `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  return HEX_RE.test(v) ? v : null;
}

const channels = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

export function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** `amount` of `b` mixed into `a` (0 = a, 1 = b). */
export function mix(a: string, b: string, amount: number): string {
  const ca = channels(a);
  const cb = channels(b);
  const t = Math.min(1, Math.max(0, amount));
  return `#${ca.map((c, i) => Math.round(c + (cb[i] - c) * t).toString(16).padStart(2, "0")).join("")}`;
}

/** `color`, moved toward black or white only as far as needed to reach `min` contrast on every background. */
export function ensureContrast(color: string, backgrounds: readonly string[], min: number): string {
  const worst = (c: string) => Math.min(...backgrounds.map((bg) => contrast(c, bg)));
  if (worst(color) >= min) return color;
  const target = worst("#000000") >= worst("#ffffff") ? "#000000" : "#ffffff";
  for (let step = 1; step <= 20; step++) {
    const next = mix(color, target, step / 20);
    if (worst(next) >= min) return next;
  }
  return target;
}

const INK = "#111111";
const PAPER = "#ffffff";

/** A button fill and its label colour with at least 4.5:1 between them. */
function fill(seed: string): { fill: string; on: string } {
  const on = contrast(PAPER, seed) >= contrast(INK, seed) ? PAPER : INK;
  return { fill: ensureContrast(seed, [on], 4.5), on };
}

/** A complete, readable palette from a brand colour or two. Every text pairing in it meets WCAG AA. */
export function derivePalette(seed: { primary: string; accent?: string | null; background?: string | null; mode?: Mode }): Palette {
  const mode = seed.mode ?? "light";
  const primary = normaliseHex(seed.primary) ?? "#2f4858";
  const accent = normaliseHex(seed.accent) ?? mix(primary, mode === "light" ? "#000000" : "#ffffff", 0.35);
  const wanted = normaliseHex(seed.background);
  const usable = wanted && (mode === "light" ? luminance(wanted) > 0.75 : luminance(wanted) < 0.05);
  const background = usable ? wanted : mode === "light" ? mix("#fdfcfb", primary, 0.025) : mix("#0f0e10", primary, 0.07);
  const surface = mode === "light" ? mix(background, primary, 0.055) : mix(background, "#ffffff", 0.06);
  const both = [background, surface];
  const text = ensureContrast(mode === "light" ? mix("#161514", primary, 0.12) : mix("#f5f3ef", primary, 0.06), both, 7);
  const muted = ensureContrast(mix(text, background, 0.32), both, 4.5);
  const p = fill(primary);
  const a = fill(accent);
  return {
    background,
    surface,
    text,
    muted,
    primary: p.fill,
    onPrimary: p.on,
    link: ensureContrast(primary, both, 4.5),
    accent: a.fill,
    onAccent: a.on,
    border: mix(background, text, 0.16),
  };
}

/** Which pairings in a palette fall short of AA. Empty when the palette is fine. */
export function paletteProblems(p: Palette): string[] {
  const pairs: Array<[keyof Palette, keyof Palette]> = [
    ["text", "background"], ["text", "surface"], ["muted", "background"], ["muted", "surface"],
    ["link", "background"], ["link", "surface"], ["onPrimary", "primary"], ["onAccent", "accent"],
  ];
  return pairs.filter(([a, b]) => contrast(p[a], p[b]) < 4.5).map(([a, b]) => `${a} on ${b}`);
}

export interface FontPairing {
  display: string;
  body: string;
  /** Google Fonts css2 `family=` parameters. */
  families: [string, string];
  displayFallback: "serif" | "sans-serif";
  displayWeight: number;
  character: string;
}

const pair = (display: string, dq: string, body: string, bq: string, displayFallback: "serif" | "sans-serif", displayWeight: number, character: string): FontPairing => ({
  display, body, families: [`${display.replace(/ /g, "+")}:${dq}`, `${body.replace(/ /g, "+")}:${bq}`], displayFallback, displayWeight, character,
});

const W = "wght@400;500;600;700";

/** A fixed list: a spec names a pairing, never a font or a stylesheet address. */
export const FONT_PAIRINGS = {
  "cormorant-jost": pair("Cormorant Garamond", "ital,wght@0,500;0,600;1,500", "Jost", "wght@300;400;500", "serif", 600, "light, editorial, beauty"),
  "playfair-karla": pair("Playfair Display", "ital,wght@0,500;0,700;1,500", "Karla", W, "serif", 700, "warm, rich, dining"),
  "barlow-condensed": pair("Barlow Condensed", "wght@600;700;800", "Barlow", "wght@400;500;600", "sans-serif", 800, "bold, practical, signage"),
  "lexend-source": pair("Lexend", "wght@500;600;700", "Source Sans 3", "wght@400;600", "sans-serif", 600, "clear, friendly, readable"),
  "source-serif": pair("Source Serif 4", "ital,wght@0,400;0,600;1,400", "Source Sans 3", "wght@400;600", "serif", 600, "human, story-led, trustworthy"),
  "newsreader-inter": pair("Newsreader", "ital,wght@0,400;0,500;1,400", "Inter", W, "serif", 500, "restrained, authoritative"),
  "archivo": pair("Archivo", "wght@600;700;800", "Archivo", "wght@400;500", "sans-serif", 800, "crisp, retail"),
  "oswald-inter": pair("Oswald", "wght@500;600;700", "Inter", W, "sans-serif", 700, "tall, high energy"),
  "space-dm": pair("Space Grotesk", "wght@500;600;700", "DM Sans", "wght@400;500", "sans-serif", 700, "modern, poster"),
  "marcellus-mulish": pair("Marcellus", "wght@400", "Mulish", "wght@300;400;600", "serif", 400, "calm, classical, retreat"),
  "manrope": pair("Manrope", "wght@600;700;800", "Manrope", "wght@400;500", "sans-serif", 700, "clean, calm, clinical"),
  "syne-inter": pair("Syne", "wght@600;700;800", "Inter", W, "sans-serif", 800, "expressive, creative"),
} satisfies Record<string, FontPairing>;

export type FontPairingId = keyof typeof FONT_PAIRINGS;
export const FONT_PAIRING_IDS = Object.keys(FONT_PAIRINGS) as [FontPairingId, ...FontPairingId[]];

export function fontsHref(id: FontPairingId): string {
  const [d, b] = FONT_PAIRINGS[id].families;
  let families: string[] = [d, b];
  const name = d.split(":")[0];
  if (name === b.split(":")[0]) {
    // One family for both jobs: ask for it once, with every weight either needs.
    const weights = [...new Set(families.flatMap((f) => f.split("wght@")[1].split(";")))].sort();
    families = [`${name}:wght@${weights.join(";")}`];
  }
  return `https://fonts.googleapis.com/css2?${families.map((f) => `family=${f}`).join("&")}&display=swap`;
}

export function fontStacks(id: FontPairingId): { display: string; body: string } {
  const f = FONT_PAIRINGS[id];
  return {
    display: `'${f.display}', ${f.displayFallback === "serif" ? "Georgia, 'Times New Roman', serif" : "system-ui, -apple-system, sans-serif"}`,
    body: `'${f.body}', system-ui, -apple-system, 'Segoe UI', sans-serif`,
  };
}

export const SHAPES = ["sharp", "soft", "round", "pill"] as const;
export const SPACINGS = ["compact", "comfortable", "airy"] as const;
/** Decoration the renderer draws in CSS or inline SVG, so a site with no photos still looks designed. */
export const ORNAMENTS = ["none", "arches", "rules", "stripes", "grid", "dots", "blobs", "frame"] as const;

export type Shape = (typeof SHAPES)[number];
export type Spacing = (typeof SPACINGS)[number];
export type Ornament = (typeof ORNAMENTS)[number];

/** Corner radius in px for buttons and for cards. */
export const SHAPE_RADII: Record<Shape, { button: number; card: number }> = {
  sharp: { button: 0, card: 0 },
  soft: { button: 8, card: 12 },
  round: { button: 14, card: 22 },
  pill: { button: 999, card: 28 },
};

/** Vertical section padding, as CSS. */
export const SPACING_SCALE: Record<Spacing, string> = {
  compact: "clamp(2.5rem, 6vw, 4.5rem)",
  comfortable: "clamp(3.5rem, 8vw, 6.5rem)",
  airy: "clamp(4.5rem, 11vw, 9rem)",
};
