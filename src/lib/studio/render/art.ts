/**
 * Drawn decoration, so a site with no photographs still looks finished. Shapes are inline SVG coloured by CSS classes
 * (`a1` brand, `a2` accent, `a3` wash, `a4` line), never by values from the spec.
 */
import type { ICONS } from "../spec";
import type { Ornament } from "../theme";
import { esc, initials } from "./context";

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

function scene(ornament: Ornament): string {
  switch (ornament) {
    case "arches":
      return `<rect class="a3f" width="400" height="500"/><path class="a1f o30" d="M40 500V230a160 160 0 0 1 320 0v270z"/><path class="a2f o60" d="M80 500V250a120 120 0 0 1 240 0v250z"/><path class="a1f" d="M120 500V270a80 80 0 0 1 160 0v230z"/><path class="a4s" d="M24 500V226a176 176 0 0 1 352 0v274"/><circle class="a2f" cx="320" cy="78" r="26"/>`;
    case "rules":
      return `<rect class="a3f" width="400" height="500"/>${range(13).map((i) => `<path class="a4s" d="M0 ${30 + i * 36}H400"/>`).join("")}<circle class="a1f" cx="200" cy="232" r="130"/><circle class="a0s" cx="200" cy="232" r="112"/><path class="a2f" d="M200 396l18 18-18 18-18-18z"/>`;
    case "stripes":
      return `<rect class="a1f" width="400" height="500"/>${range(9).map((i) => `<path class="a0f o10" d="M${-260 + i * 90} 500L${-10 + i * 90} 0h34L${-226 + i * 90} 500z"/>`).join("")}<path class="a2f" d="M0 392h400v34H0z"/><path class="a3f" d="M0 426h400v74H0z"/>${range(10).map((i) => `<path class="a1f" d="M${i * 46 - 20} 426h23l-24 34h-23z"/>`).join("")}`;
    case "grid":
      return `<rect class="a3f" width="400" height="500"/>${range(9).map((i) => `<path class="a4s" d="M${i * 50} 0V500"/>`).join("")}${range(11).map((i) => `<path class="a4s" d="M0 ${i * 50}H400"/>`).join("")}<rect class="a1f" x="50" y="100" width="150" height="200" rx="26"/><rect class="a2f" x="200" y="150" width="150" height="100" rx="26"/><rect class="a1f o30" x="200" y="250" width="100" height="150" rx="26"/><circle class="a2f o60" cx="100" cy="350" r="50"/>`;
    case "dots":
      return `<rect class="a3f" width="400" height="500"/>${range(12).flatMap((y) => range(10).map((x) => `<circle class="a4f" cx="${22 + x * 40}" cy="${26 + y * 40}" r="3"/>`)).join("")}<circle class="a1f" cx="190" cy="260" r="138"/><circle class="a2f o90" cx="292" cy="148" r="62"/><circle class="a0s" cx="190" cy="260" r="104"/>`;
    case "blobs":
      return `<rect class="a3f" width="400" height="500"/><path class="a1f" d="M212 82c92 6 160 70 150 166-10 98-58 190-168 186C96 430 30 362 40 262 50 164 112 76 212 82z"/><path class="a2f o90" d="M300 40c52 4 86 48 72 94-15 47-74 62-114 36-42-28-46-90-6-116 14-10 29-15 48-14z"/><path class="a1f o30" d="M70 372c40-14 100 10 108 52 9 46-38 82-88 70-52-12-74-104-20-122z"/>`;
    case "frame":
      return `<rect class="a3f" width="400" height="500"/><rect class="a1f" x="62" y="70" width="276" height="360"/><path class="a4s" d="M34 42h276v360H34z"/><path class="a2s" d="M90 98h276v360H90z"/><circle class="a2f" cx="200" cy="250" r="88"/>`;
    default:
      return `<rect class="a1f" width="400" height="500"/><circle class="a2f" cx="318" cy="110" r="150"/><circle class="a0f o10" cx="60" cy="440" r="180"/>`;
  }
}

/** A large drawn panel carrying the business's initials. Decorative, so hidden from screen readers. */
export function artPanel(ornament: Ornament, name: string, className = ""): string {
  const mono = name ? initials(name) : "";
  const at = ornament === "arches" ? 372 : ornament === "rules" ? 258 : ornament === "frame" || ornament === "dots" ? 276 : 260;
  return `<div class="art ${className}" aria-hidden="true"><svg viewBox="0 0 400 500" preserveAspectRatio="xMidYMid slice" focusable="false">${scene(ornament)}${mono ? `<text class="mono${ornament === "grid" ? " mono-s" : ""}" x="${ornament === "grid" ? 125 : 200}" y="${ornament === "grid" ? 226 : at}">${esc(mono)}</text>` : ""}</svg></div>`;
}

/** A small tile used where an item has no photograph. `n` varies the look from one card to the next. */
export function tile(name: string, n: number): string {
  return `<div class="tile tile-${n % 4}" aria-hidden="true"><span>${esc(initials(name))}</span></div>`;
}

type IconName = (typeof ICONS)[number] | "arrow" | "mail";

const PATHS: Record<IconName, string> = {
  check: "M5 12.5l4.5 4.5L19 7.5",
  star: "M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.9z",
  clock: "M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  "map-pin": "M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
  phone: "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A15 15 0 0 1 3 6a2 2 0 0 1 2-2",
  shield: "M12 3l7 3v5c0 5-3 8.5-7 10-4-1.500-7-5-7-10V6zM9 12l2 2 4-4",
  heart: "M12 20s-8-4.6-8-10.5A4.5 4.5 0 0 1 12 6a4.5 4.5 0 0 1 8 3.500C20 15.4 12 20 12 20z",
  leaf: "M5 19c0-8 5-13 15-14 0 10-5 15-13 14M5 19c2-5 5-8 9-9",
  spark: "M12 3v5M12 16v5M3 12h5M16 12h5M6 6l3 3M15 15l3 3M18 6l-3 3M9 15l-3 3",
  tool: "M14 6a4 4 0 0 0 5 5l-9 9a2.500 2.500 0 0 1-3.500-3.500l9-9M14 6a4 4 0 0 1 5-2l-3 3 1 3 3 1 3-3a4 4 0 0 1-4 3",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  users: "M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20a6.500 6.500 0 0 1 13 0M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14a6 6 0 0 1 3.500 6",
  book: "M12 6c-2-1.500-5-2-8-1.500v14c3-.5 6 0 8 1.500 2-1.500 5-2 8-1.500v-14c-3-.5-6 0-8 1.500zM12 6v14",
  gift: "M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7C9 7 7 6 7 4.500S9.500 3 12 7zm0 0c3 0 5-1 5-2.500S14.500 3 12 7z",
  home: "M4 11l8-7 8 7v9h-5v-6H9v6H4z",
  cup: "M5 8h11v6a5 5 0 0 1-5 5H10a5 5 0 0 1-5-5zM16 9h2a2.500 2.500 0 0 1 0 5h-2M8 3v2M12 3v2",
  arrow: "M5 12h14M13 6l6 6-6 6",
  mail: "M3 6h18v12H3zM3 7l9 6 9-6",
};

export function icon(name: IconName, className = ""): string {
  return `<svg class="ic ${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${PATHS[name]}"/></svg>`;
}

export function stars(rating: number | null): string {
  if (!rating || rating < 1) return "";
  const n = Math.min(5, Math.round(rating));
  return `<span class="stars" role="img" aria-label="${n} out of 5 stars">${"★".repeat(n)}<span>${"★".repeat(5 - n)}</span></span>`;
}
