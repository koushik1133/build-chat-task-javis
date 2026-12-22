/**
 * The part of `./spec` that screens import. No zod here, so it stays out of browser bundles; `./spec` re-exports
 * all of it, so server code is unchanged.
 */
export const CHART_TYPES = ["table", "bar", "line", "pie", "kpi"] as const;
