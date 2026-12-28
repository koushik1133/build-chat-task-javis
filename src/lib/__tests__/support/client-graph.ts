/**
 * Which source files end up in the browser, worked out from the imports: everything reachable from a "use client"
 * module without going through a type-only import. An `import()` arrives later, in its own chunk, so it is only
 * followed when asked (`lazy`).
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const SRC = path.resolve("src");

export interface Module {
  /** Relative to `src`, with forward slashes. */
  file: string;
  client: boolean;
  server: boolean;
  /** Local files imported at run time, relative to `src`. */
  imports: string[];
  /** Local files fetched later with `import()`. */
  lazy: string[];
  packages: string[];
  source: ts.SourceFile;
}

const cache = new Map<string, Module | null>();
const relative = (abs: string) => path.relative(SRC, abs).split(path.sep).join("/");

function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(SRC, spec.slice(2)) : path.resolve(SRC, path.dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (/\.tsx?$/.test(c) && existsSync(c) && statSync(c).isFile()) return relative(c);
  }
  return null;
}

export function moduleAt(file: string): Module | null {
  const hit = cache.get(file);
  if (hit !== undefined) return hit;
  const abs = path.join(SRC, file);
  if (!existsSync(abs)) return null;
  const source = ts.createSourceFile(file, readFileSync(abs, "utf8"), ts.ScriptTarget.Latest, true);
  const imports: string[] = [];
  const packages: string[] = [];
  for (const st of source.statements) {
    if (!(ts.isImportDeclaration(st) || ts.isExportDeclaration(st)) || !st.moduleSpecifier || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    if (ts.isExportDeclaration(st) && st.isTypeOnly) continue;
    if (ts.isImportDeclaration(st) && st.importClause) {
      const c = st.importClause;
      const named = c.namedBindings && ts.isNamedImports(c.namedBindings) ? c.namedBindings.elements : null;
      if (c.isTypeOnly || (!c.name && named && named.length > 0 && named.every((e) => e.isTypeOnly))) continue;
    }
    const spec = st.moduleSpecifier.text;
    if (spec.startsWith("@/") || spec.startsWith(".")) {
      const to = resolve(file, spec);
      if (to) imports.push(to);
    } else packages.push(spec);
  }
  const lazy: string[] = [];
  const findLazy = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const spec = n.arguments[0];
      const to = spec && ts.isStringLiteral(spec) && (spec.text.startsWith("@/") || spec.text.startsWith(".")) ? resolve(file, spec.text) : null;
      if (to) lazy.push(to);
    }
    ts.forEachChild(n, findLazy);
  };
  findLazy(source);
  const first = source.statements[0];
  const directive = first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) ? first.expression.text : null;
  const mod = { file, client: directive === "use client", server: directive === "use server", imports, lazy, packages, source };
  cache.set(file, mod);
  return mod;
}

/** Route files under `src/<dir>` (pages, layouts and the boundaries Next renders around them). */
export function routeFiles(dir = "app"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(SRC, dir), { withFileTypes: true })) {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...routeFiles(file));
    else if (/^(page|layout|error|loading|template|not-found|global-error)\.tsx?$/.test(entry.name)) out.push(file);
  }
  return out;
}

/** The layouts that wrap a route file, nearest first. */
export function layoutsOf(file: string): string[] {
  const out: string[] = [];
  for (let d = path.posix.dirname(file); d.startsWith("app"); d = path.posix.dirname(d)) if (existsSync(path.join(SRC, d, "layout.tsx"))) out.push(`${d}/layout.tsx`);
  return out;
}

/** Browser modules reached from these entries, each with the module that first pulled it in. */
export function browserModules(entries: string[], { lazy = false } = {}): Map<string, string | null> {
  const parent = new Map<string, string | null>();
  const queue: string[] = [];
  const seen = new Set<string>();
  const stack = [...entries];
  while (stack.length) {
    const file = stack.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const m = moduleAt(file);
    if (!m) continue;
    if (!m.client) stack.push(...m.imports, ...(lazy ? m.lazy : []));
    else if (!parent.has(file)) {
      parent.set(file, null);
      queue.push(file);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const m = moduleAt(queue[i]);
    if (!m || m.server) continue;
    for (const to of lazy ? [...m.imports, ...m.lazy] : m.imports) {
      if (parent.has(to)) continue;
      parent.set(to, queue[i]);
      queue.push(to);
    }
  }
  return parent;
}

export function chain(parent: Map<string, string | null>, file: string): string {
  const out = [file];
  for (let f = parent.get(file); f; f = parent.get(f)) out.push(f);
  return out.join(" <- ");
}

/** String literals and template heads in a module that start with `prefix`. */
export function literals(file: string, prefix: string): string[] {
  const m = moduleAt(file);
  const out: string[] = [];
  const visit = (n: ts.Node) => {
    if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && n.text.startsWith(prefix)) out.push(n.text);
    else if (ts.isTemplateExpression(n) && n.head.text.startsWith(prefix)) out.push(n.head.text);
    ts.forEachChild(n, visit);
  };
  if (m) visit(m.source);
  return out;
}
