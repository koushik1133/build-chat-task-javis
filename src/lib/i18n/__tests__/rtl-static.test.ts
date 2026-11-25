import { existsSync, readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";
import { describe, expect, it } from "vitest";
import allowlist from "@/lib/i18n/rtl-allowlist.json";

/**
 * RTL guard: shared UI kit and customer-facing surfaces must use logical
 * Tailwind utilities so Arabic (dir="rtl") mirrors correctly. Physical
 * left/right utilities fail this test unless listed in rtl-allowlist.json.
 */
const ROOT = process.cwd();

export const RTL_CHECKED_DIRS = [
  "src/components/ui",
  "src/components/i18n",
  "src/components/portal",
  "src/components/shop",
  "src/components/engage",
  "src/components/branding",
  "src/components/fundraising",
  "src/components/learning",
  "src/components/spend",
  "src/app/p",
  "src/app/book",
  "src/app/help",
  "src/app/m",
  "src/app/s",
  "src/app/u",
  "src/app/shop",
  "src/app/track",
  "src/app/join",
  "src/app/reviews",
  "src/app/learn",
  "src/app/give",
  "src/app/events",
  "src/app/tickets",
  "src/app/checkin",
  "src/app/careers",
  "src/app/dine",
  "src/app/kitchen",
  "src/components/restaurant",
  "src/app/invite",
  "src/app/offline",
];

/** Single files: the app shell, and public components whose folder is shared with app-only screens. */
export const RTL_CHECKED_FILES = [
  "src/components/sidebar.tsx",
  "src/components/app-shell.tsx",
  "src/components/pinned-nav.tsx",
  "src/components/search-button.tsx",
  "src/components/global-notification-bell.tsx",
  "src/components/notification-bell.tsx",
  "src/components/copilot-drawer.tsx",
  "src/components/command-palette.tsx",
  "src/components/command-palette-body.tsx",
  "src/components/global-shortcuts.tsx",
  "src/components/shortcuts-dialog.tsx",
  "src/components/feature-request-button.tsx",
  "src/components/page-container.tsx",
  "src/components/product-tour.tsx",
  "src/components/events/public-shell.tsx",
];

/** Physical-direction utilities (any variant prefix, optional negative). */
const PHYSICAL =
  /(?<![\w-])(?:[a-z0-9-]+:)*-?(?:ml|mr|pl|pr|left|right|scroll-ml|scroll-mr|scroll-pl|scroll-pr)-(?:\d|px|auto|full|\[|\d\/)[\w./[\]%-]*|(?<![\w-])(?:[a-z0-9-]+:)*(?:text-(?:left|right)|float-(?:left|right)|clear-(?:left|right)|rounded-(?:l|r|tl|tr|bl|br)(?:-[\w[\].]+)?|border-(?:l|r)(?:-[\w[\].]+)?)(?![\w-])/g;

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    if (name === "__tests__" || name === "node_modules") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(tsx|ts)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

/** Only scan string literals / template text (where class names live), not identifiers or comments. */
function classTokens(src: string): string[] {
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const strings = noComments.match(/"[^"\n]*"|'[^'\n]*'|`[^`]*`/g) ?? [];
  const found: string[] = [];
  for (const s of strings) for (const m of s.matchAll(PHYSICAL)) found.push(m[0]);
  return found;
}

export function rtlViolations(): Array<{ file: string; token: string }> {
  const allow = allowlist as unknown as Record<string, Record<string, string> | string>;
  const out: Array<{ file: string; token: string }> = [];
  const files = new Set([...RTL_CHECKED_DIRS.flatMap((d) => walk(join(ROOT, d))), ...RTL_CHECKED_FILES.map((f) => join(ROOT, f))]);
  for (const f of files) {
    const rel = relative(ROOT, f);
    const allowed = typeof allow[rel] === "object" ? Object.keys(allow[rel] as Record<string, string>) : [];
    for (const token of classTokens(readFileSync(f, "utf8"))) {
      const bare = token.replace(/^(?:[a-z0-9-]+:)*-?/, "");
      if (allowed.includes(token) || allowed.includes(bare)) continue;
      out.push({ file: rel, token });
    }
  }
  return out;
}

describe("RTL static check", () => {
  it("detects physical utilities (self-test)", () => {
    const toks = classTokens(`const a = "ml-2 sm:pr-4 -mr-1.5 text-left rounded-l-md border-r left-3 ms-2 text-start";`);
    expect(toks).toEqual(["ml-2", "sm:pr-4", "-mr-1.5", "text-left", "rounded-l-md", "border-r", "left-3"]);
    expect(classTokens(`const b = "space-x-2 mx-auto px-4 inset-x-0 border-l-transparent";`)).toEqual(["border-l-transparent"]);
    expect(classTokens(`// ml-2 in a comment\nconst c = "rtl:rotate-180";`)).toEqual([]);
  });

  it("every listed path exists, and arrow icons that mean back/forward mirror", () => {
    for (const p of [...RTL_CHECKED_DIRS, ...RTL_CHECKED_FILES]) expect(existsSync(join(ROOT, p)), p).toBe(true);
    const unmirrored: string[] = [];
    for (const d of RTL_CHECKED_DIRS.filter((x) => x.startsWith("src/app/") || /learning|portal|shop|engage/.test(x))) {
      for (const f of walk(join(ROOT, d))) {
        for (const m of readFileSync(f, "utf8").matchAll(/<(?:Arrow|Chevron)(?:Left|Right)\b[^>]*>/g)) {
          if (!m[0].includes("rtl:")) unmirrored.push(`${relative(ROOT, f)}: ${m[0]}`);
        }
      }
    }
    expect(unmirrored).toEqual([]);
  });

  it("UI kit and public surfaces use logical utilities only", () => {
    const v = rtlViolations();
    expect(v.map((x) => `${x.file}: ${x.token}`)).toEqual([]);
  });
});
