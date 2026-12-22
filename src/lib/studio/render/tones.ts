/** The colours of each section band, derived from the palette so every text pairing stays readable. Pure. */
import type { TONES } from "../spec";
import { contrast, ensureContrast, mix, type Palette } from "../theme";

export type Tone = (typeof TONES)[number];

export function toneColors(p: Palette, tone: Tone): Palette {
  if (tone === "surface") return { ...p, background: p.surface, surface: p.background };
  if (tone === "primary") {
    const on = p.onPrimary;
    const away = contrast("#ffffff", p.primary) >= contrast("#111111", p.primary) ? "#000000" : "#ffffff";
    const surface = mix(p.primary, away, 0.14);
    const muted = ensureContrast(mix(on, p.primary, 0.14), [p.primary, surface], 4.5);
    return { background: p.primary, surface, text: on, muted, primary: on, onPrimary: p.primary, link: on, accent: p.accent, onAccent: p.onAccent, border: mix(p.primary, on, 0.3) };
  }
  if (tone === "contrast") {
    const background = p.text;
    const surface = mix(background, p.background, 0.07);
    const both = [background, surface];
    const text = ensureContrast(p.background, both, 7);
    const muted = ensureContrast(mix(text, background, 0.28), both, 4.5);
    // The brand button must still stand out from the inverted band.
    const stands = contrast(p.primary, background) >= 2.2;
    return {
      background, surface, text, muted,
      primary: stands ? p.primary : text,
      onPrimary: stands ? p.onPrimary : background,
      link: ensureContrast(p.link, both, 4.5),
      accent: p.accent, onAccent: p.onAccent,
      border: mix(background, text, 0.2),
    };
  }
  return p;
}
