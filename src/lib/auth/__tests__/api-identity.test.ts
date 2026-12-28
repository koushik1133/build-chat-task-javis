/**
 * The middleware no longer asks the auth server about API calls, so no API handler may lean on the half-minute memory of
 * a verified token. Every handler that reads identity that way must first call something that asks the auth server.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "__tests__" || e.name === "__integration__" ? [] : files(join(dir, e.name))) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []
  );

const REMEMBERED = /\b(getServerSession|getSessionGate|getSessionSecurity|resolveDataId|requireStepUp|decodeSessionClaims)\s*\(|auth\.getSession\(/;
const ASKS = /\b(requireScope|requireUser|requireAccount|requirePaymentAdmin)\(/;

describe("API handlers and remembered identity", () => {
  it("authenticate with the auth server before reading anything remembered", () => {
    const bad: string[] = [];
    let checked = 0;
    for (const file of files("src/app/api")) {
      for (const handler of readFileSync(file, "utf8").split(/^(?=export )/m)) {
        const remembered = REMEMBERED.exec(handler);
        if (!remembered) continue;
        checked += 1;
        const asks = ASKS.exec(handler);
        if (!asks || asks.index > remembered.index) bad.push(`${file}: ${remembered[0]}`);
      }
    }
    expect(bad).toEqual([]);
    expect(checked).toBeGreaterThan(5);
  });

  it("reaches remembered identity from shared code only through the step-up check covered above", () => {
    const readers = files("src/lib").filter((f) => REMEMBERED.test(readFileSync(f, "utf8"))).sort();
    expect(readers).toEqual(["src/lib/auth/session-scope.ts", "src/lib/security/claims.ts", "src/lib/security/step-up.ts", "src/lib/supabase/middleware.ts", "src/lib/supabase/server.ts"]);
    expect(files("src/app/api").filter((f) => /auth\/session-scope/.test(readFileSync(f, "utf8")))).toEqual([]);
  });
});
