import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  // tsconfig keeps JSX for Next to compile; tests that render a component need it compiled here.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Database suites share one Postgres, and the billing and reminder sweeps they call act on every business in it,
    // so files that run at the same time change each other's rows. One file at a time when the database is on.
    fileParallelism: process.env.DB_INTEGRATION !== "1",
    // With DB_INTEGRATION=1, refuses any database that is not local (no-op otherwise).
    setupFiles: ["./src/__integration__/db-guard.ts"],
    // Integration suites live in src/__integration__ and self-skip unless DB_INTEGRATION=1.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    clearMocks: true,
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
});
