/** zod is about 13 kB of compressed script. Screens import types, constants and helpers from modules that do not pull it in. */
import { expect, it } from "vitest";
import { browserModules, chain, moduleAt, routeFiles } from "./support/client-graph";

/** AI Studio is being rebuilt; its spec module is left alone for now. */
const ALLOWED = ["lib/studio/spec.ts"];

/** Fetched after the automation editor is on screen, to warn about a step while it is being written. */
const ALLOWED_LATER = ["lib/automations/schema.ts"];

function withZod(lazy: boolean, allowed: string[]) {
  const graph = browserModules(routeFiles(), { lazy });
  expect(graph.size).toBeGreaterThan(300);
  return [...graph.keys()].filter((f) => moduleAt(f)?.packages.includes("zod") && !allowed.includes(f)).map((f) => chain(graph, f));
}

it("no screen's script includes zod", () => {
  expect(withZod(false, ALLOWED)).toEqual([]);
});

it("nothing fetched later brings it in either, apart from the automation editor's checks", () => {
  expect(withZod(true, [...ALLOWED, ...ALLOWED_LATER])).toEqual([]);
});
