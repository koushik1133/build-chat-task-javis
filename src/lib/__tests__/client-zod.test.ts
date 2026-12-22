/** zod is about 13 kB of compressed script. Screens import types, constants and helpers from modules that do not pull it in. */
import { expect, it } from "vitest";
import { browserModules, chain, moduleAt, routeFiles } from "./support/client-graph";

/** AI Studio is being rebuilt; its spec module is left alone for now. */
const ALLOWED = ["lib/studio/spec.ts"];

it("no screen's script includes zod", () => {
  const graph = browserModules(routeFiles());
  expect(graph.size).toBeGreaterThan(300);
  const bad = [...graph.keys()].filter((f) => moduleAt(f)?.packages.includes("zod") && !ALLOWED.includes(f));
  expect(bad.map((f) => chain(graph, f))).toEqual([]);
});
