#!/usr/bin/env node
/**
 * Translation report.
 *
 *   node scripts/i18n-report.mjs                 coverage per locale + hard-coded string heuristics
 *   node scripts/i18n-report.mjs --missing fr    list the keys fr has not translated
 *   node scripts/i18n-report.mjs --json          machine-readable output
 *   node scripts/i18n-report.mjs --min 90        exit 1 when any locale's public/docs coverage is below 90%
 *
 * Reads the TypeScript catalogs directly (transpiled in memory), so it needs no
 * build step and no database. The hard-coded string list is a heuristic: it
 * reads JSX text and a handful of attributes on customer-facing pages, and can
 * both miss strings and list things that are not prose. Read it, do not gate on it.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

// ---- load catalogs ---------------------------------------------------------

const modules = new Map();

function resolveModule(spec, from) {
  const base = spec.startsWith("@/") ? join(ROOT, "src", spec.slice(2)) : resolve(dirname(from), spec);
  for (const p of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  throw new Error(`Cannot resolve ${spec} from ${relative(ROOT, from)}`);
}

function load(file) {
  if (modules.has(file)) return modules.get(file).exports;
  const mod = { exports: {} };
  modules.set(file, mod);
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    fileName: file,
  });
  new Function("module", "exports", "require", outputText)(mod, mod.exports, (s) => load(resolveModule(s, file)));
  return mod.exports;
}

const { RAW_CATALOGS, LOCALES } = load(join(ROOT, "src/lib/i18n/index.ts"));
const { PDF_LOCALES } = load(join(ROOT, "src/lib/i18n/pdf.ts"));

const PLURAL = /\.(zero|one|two|few|many|other)$/;

/** Text with no words outside its placeholders ("{count} × {price}") reads the same in every language. */
const wordless = (s) => !/\p{L}/u.test(s.replace(/\{\w+\}/g, ""));

/**
 * Keys a locale must supply: every English key except wordless templates, plural
 * `.one` in languages with a single form, and `pdf.*` for scripts the PDF writer
 * cannot draw (those PDFs use English labels — docs/I18N.md).
 */
function requiredKeys(en, locale) {
  const cats = new Set(new Intl.PluralRules(locale).resolvedOptions().pluralCategories);
  return Object.keys(en).filter((k) => {
    if (wordless(en[k])) return false;
    if (k.startsWith("pdf.") && !PDF_LOCALES.includes(locale)) return false;
    const m = PLURAL.exec(k);
    return !m || `${k.replace(PLURAL, "")}.other` in en === false || m[1] === "other" || cats.has(m[1]);
  });
}

const coverage = {};
for (const [group, byLocale] of Object.entries(RAW_CATALOGS)) {
  for (const locale of LOCALES) {
    const need = requiredKeys(byLocale.en, locale);
    const have = byLocale[locale];
    const missing = need.filter((k) => !have[k] || !String(have[k]).trim());
    (coverage[locale] ??= {})[group] = { total: need.length, done: need.length - missing.length, missing };
  }
}

// ---- hard-coded strings ----------------------------------------------------

/** Customer-facing code: page directories plus the component folders only they render. */
export const PUBLIC_DIRS = [
  "src/app/p", "src/app/book", "src/app/help", "src/app/shop", "src/app/join", "src/app/track", "src/app/s",
  "src/app/u", "src/app/m", "src/app/reviews", "src/app/learn", "src/app/give", "src/app/events", "src/app/tickets",
  "src/app/checkin", "src/app/careers", "src/components/portal", "src/components/shop", "src/components/branding",
  "src/components/engage", "src/app/invite", "src/app/offline",
];

/** Public components that live in a folder shared with the signed-in app. */
const PUBLIC_FILES = [
  "src/components/events/public-shell.tsx", "src/components/learning/course-cta.tsx", "src/components/learning/learner-player.tsx",
  "src/components/fundraising/donate-form.tsx", "src/components/fundraising/start-page-form.tsx", "src/components/fundraising/verify-page.tsx",
  "src/components/spend/crew-expenses.tsx", "src/components/spend/item-form.tsx",
];

const TEXT_ATTRS = new Set(["aria-label", "placeholder", "title", "alt", "label", "description", "subtitle", "hint", "confirmLabel", "cancelLabel", "submitLabel"]);
const PROPER = new Set(["KernelHub", "PayPal", "Stripe", "Google", "Apple", "Outlook", "WhatsApp", "PDF", "ICS", "QR", "OK", "ID"]);

function walk(dir, out = []) {
  const abs = join(ROOT, dir);
  if (!existsSync(abs)) return out;
  for (const name of readdirSync(abs)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const rel = join(dir, name);
    if (statSync(join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.tsx$/.test(name) && !/\.test\.tsx$/.test(name)) out.push(rel);
  }
  return out;
}

/** Prose = two or more letters in a row that is not just a proper noun, a URL, or a code-like token. */
function looksLikeProse(text) {
  const s = text.replace(/\s+/g, " ").trim();
  if (!/\p{L}{2,}/u.test(s)) return false;
  if (PROPER.has(s)) return false;
  if (/^(https?:|mailto:|tel:|#|\/)/.test(s)) return false;
  if (/^[a-z0-9_-]+$/.test(s)) return false; // a code or key, not prose
  return true;
}

export function hardCodedStrings(files) {
  const out = [];
  for (const file of files) {
    const src = ts.createSourceFile(file, readFileSync(join(ROOT, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const push = (node, kind, text) => {
      if (!looksLikeProse(text)) return;
      const { line } = src.getLineAndCharacterOfPosition(node.getStart(src));
      out.push({ file, line: line + 1, kind, text: text.replace(/\s+/g, " ").trim().slice(0, 100) });
    };
    const visit = (node) => {
      if (ts.isJsxText(node)) push(node, "text", node.text);
      else if (ts.isJsxAttribute(node) && node.initializer) {
        const name = node.name.getText(src);
        const init = node.initializer;
        if (TEXT_ATTRS.has(name)) {
          if (ts.isStringLiteral(init)) push(node, name, init.text);
          else if (ts.isJsxExpression(init) && init.expression) visitExpr(init.expression, name, push);
        }
      } else if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) {
        visitExpr(node.expression, "expr", push);
      } else if (ts.isCallExpression(node) && /^(set(Error|Err|Msg|Message|Notice|Status)|toast(\.\w+)?|announce)$/.test(node.expression.getText(src))) {
        for (const a of node.arguments) visitExpr(a, "message", push);
      }
      ts.forEachChild(node, visit);
    };
    visit(src);
  }
  return out;
}

/** String literals reachable through ?:, ||, ?? and template literals — not call arguments (those are t("key")). */
function visitExpr(e, kind, push) {
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) push(e, kind, e.text);
  else if (ts.isTemplateExpression(e)) push(e, kind, [e.head.text, ...e.templateSpans.map((s) => s.literal.text)].join(" "));
  else if (ts.isConditionalExpression(e)) {
    visitExpr(e.whenTrue, kind, push);
    visitExpr(e.whenFalse, kind, push);
  } else if (ts.isBinaryExpression(e) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.PlusToken].includes(e.operatorToken.kind)) {
    if (e.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) visitExpr(e.left, kind, push);
    visitExpr(e.right, kind, push);
  } else if (ts.isParenthesizedExpression(e)) visitExpr(e.expression, kind, push);
}

const files = [...new Set(PUBLIC_DIRS.flatMap((d) => walk(d)).concat(PUBLIC_FILES))];
const hard = hardCodedStrings(files);

// ---- output ----------------------------------------------------------------

const pct = (c) => (c.total ? (100 * c.done) / c.total : 100);

if (flag("missing")) {
  const locale = opt("missing");
  if (!coverage[locale]) {
    console.error(`Unknown locale "${locale}". One of: ${LOCALES.join(", ")}`);
    process.exit(2);
  }
  for (const [group, c] of Object.entries(coverage[locale])) for (const k of c.missing) console.log(`${group}\t${k}\t${JSON.stringify(RAW_CATALOGS[group].en[k])}`);
  process.exit(0);
}

if (flag("json")) {
  console.log(JSON.stringify({ coverage, hardCoded: hard }, null, 2));
} else {
  const groups = Object.keys(RAW_CATALOGS);
  console.log("Translation coverage (translated keys / keys the locale needs)\n");
  console.log(["locale", ...groups.map((g) => g.padStart(18))].join(" "));
  for (const l of LOCALES) {
    console.log([l.padEnd(6), ...groups.map((g) => `${coverage[l][g].done}/${coverage[l][g].total} ${pct(coverage[l][g]).toFixed(1)}%`.padStart(18))].join(" "));
  }
  const byFile = new Map();
  for (const h of hard) byFile.set(h.file, [...(byFile.get(h.file) ?? []), h]);
  console.log(`\nPossible hard-coded strings on public pages: ${hard.length} in ${byFile.size} of ${files.length} files (heuristic)\n`);
  for (const [file, list] of byFile) {
    console.log(file);
    for (const h of list) console.log(`  ${String(h.line).padStart(4)}  ${h.kind.padEnd(12)} ${h.text}`);
  }
}

const min = Number(opt("min"));
if (Number.isFinite(min) && opt("min") !== undefined) {
  const low = LOCALES.filter((l) => ["public", "docs"].some((g) => pct(coverage[l][g]) < min));
  if (low.length) {
    console.error(`\nBelow ${min}%: ${low.join(", ")}`);
    process.exit(1);
  }
}
