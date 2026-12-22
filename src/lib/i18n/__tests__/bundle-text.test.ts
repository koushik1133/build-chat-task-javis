/**
 * The customer-facing `public.*` catalog stays out of the script every screen downloads, and every screen that uses one
 * of its strings is still given it, in every language.
 */
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { I18nProvider, useT } from "@/components/i18n/provider";
import { SIGNED_IN_PUBLIC_PREFIXES, signedInPublicStrings } from "@/components/i18n/signed-in-public";
import { LOCALES, getMessages, type MessageKey, type Messages } from "@/lib/i18n";
import { en as enPublic } from "@/lib/i18n/locales/public/en";
import { browserModules, chain, layoutsOf, literals, moduleAt, routeFiles } from "@/lib/__tests__/support/client-graph";

const signedIn = routeFiles().filter((f) => f.startsWith("app/(app)/"));
const rest = routeFiles().filter((f) => !f.startsWith("app/(app)/"));
// Parts loaded later (dialogs, the command palette) need their strings too, so `import()` is followed here.
const graphOf = (route: string) => browserModules([route, ...layoutsOf(route)], { lazy: true });

function shown(key: MessageKey, messages: Messages | null) {
  const Text = () => React.createElement(React.Fragment, null, useT()(key));
  const text = React.createElement(Text);
  // The provider's props type asks for `children`; React takes it from the third argument.
  const wrap = React.createElement as (type: typeof I18nProvider, props: object, child: React.ReactNode) => React.ReactElement;
  return renderToStaticMarkup(messages ? wrap(I18nProvider, { locale: "en", messages }, text) : text);
}

describe("the browser's English fallback", () => {
  it("holds the app's strings but not the customer-facing catalog", () => {
    expect(shown("common.save", null)).toBe("Save");
    expect(shown("public.common.tooManyRequests", null)).toBe("public.common.tooManyRequests");
  });

  it("is not reached by the assembled customer-facing catalog from any screen", () => {
    const graph = browserModules(routeFiles(), { lazy: true });
    const bad = [...graph.keys()].filter((f) => /^lib\/i18n\/locales\/public\/(?!source\/)/.test(f) || f === "components/i18n/signed-in-public.ts");
    expect(bad.map((f) => chain(graph, f))).toEqual([]);
  });
});

describe("signed-in screens", () => {
  /** Routes that hand their own set of public strings to the components below them. */
  const SUPPLIED: Array<[route: RegExp, keys: (k: string) => boolean]> = [
    [/^app\/\(app\)\/learning\/training\//, () => true],
    [/^app\/\(app\)\/time-clock\//, (k) => k.startsWith("public.clock.") || k === "public.common.tooManyRequests"],
  ];
  /** Modules shared with customer pages whose keys belong to functions only those pages call. */
  const CUSTOMER_ONLY = ["lib/billing/doc-view.ts", "lib/payments/reason-keys.ts"];
  const fromLayout = (k: string) => SIGNED_IN_PUBLIC_PREFIXES.some((p) => k.startsWith(p));

  it("are given every public string they use", () => {
    const missing = new Set<string>();
    for (const route of signedIn) {
      const graph = graphOf(route);
      for (const file of graph.keys()) {
        if (CUSTOMER_ONLY.includes(file) || file.startsWith("lib/i18n/locales/")) continue;
        for (const key of literals(file, "public.")) {
          if (fromLayout(key) || SUPPLIED.some(([r, has]) => r.test(route) && has(key))) continue;
          missing.add(`${key} in ${file} on ${route}`);
        }
      }
    }
    expect([...missing]).toEqual([]);
  });

  it("call none of the customer-only helpers in those shared modules", () => {
    const graph = browserModules(signedIn, { lazy: true });
    const users = [...graph.keys()].filter((f) => !CUSTOMER_ONLY.includes(f) && /\b(docErrorMessage|cardReasonKey|PAYMENT_ERROR_KEYS)\b/.test(moduleAt(f)?.source.text ?? ""));
    // The lesson player is supplied with every public string by its layout.
    expect(users.filter((f) => !["components/i18n/public-error.ts"].includes(f))).toEqual([]);
  });

  it("get what the app layout sends", () => {
    expect(moduleAt("app/(app)/layout.tsx")?.source.text).toContain("messages={{ ...signedInPublicStrings, ...getMessages(locale) }}");
    const messages = { ...signedInPublicStrings, ...getMessages("es") };
    for (const key of ["public.expenses.form.kind", "public.give.raised", "public.doc.status.sent", "public.doc.items.caption"] as const) {
      expect(shown(key, messages)).toBe(renderToStaticMarkup(React.createElement(React.Fragment, null, enPublic[key])));
    }
    // A small part of the catalog, not the catalog again.
    expect(JSON.stringify(signedInPublicStrings).length).toBeLessThan(8_000);
  });
});

describe("customer pages", () => {
  it("that use these strings are wrapped in a provider of them", () => {
    const bare: string[] = [];
    for (const route of rest) {
      const graph = graphOf(route);
      if (![...graph.keys()].some((f) => !f.startsWith("lib/i18n/locales/") && literals(f, "public.").length > 0)) continue;
      const seen = new Set<string>();
      const stack = [route, ...layoutsOf(route)];
      let wrapped = false;
      while (stack.length && !wrapped) {
        const file = stack.pop() as string;
        if (seen.has(file)) continue;
        seen.add(file);
        const m = moduleAt(file);
        if (!m) continue;
        wrapped = !file.startsWith("components/i18n/") && /<(PublicI18n|ShopI18n)\b/.test(m.source.text);
        stack.push(...m.imports);
      }
      if (!wrapped) bare.push(route);
    }
    expect(bare).toEqual([]);
  });

  it.each(LOCALES)("get the whole catalog in %s", (locale) => {
    const messages = getMessages(locale, "public") as Record<string, string | undefined>;
    expect(Object.keys(enPublic).filter((k) => !messages[k])).toEqual([]);
    const key = "public.common.tooManyRequests";
    expect(shown(key, messages)).not.toContain("public.");
  });
});
