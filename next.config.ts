import type { NextConfig } from "next";
import path from "path";
import { buildSecurityHeaders, EMBEDDABLE_ROUTE_SOURCES } from "./src/lib/security-headers";

// Vercel's 8 GB build machine runs out of memory type checking after it has compiled. GitHub type checks and lints every
// push (.github/workflows/ci.yml), so the Vercel build leaves it to that.
const onVercel = process.env.VERCEL === "1";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  typescript: { ignoreBuildErrors: onVercel },
  // Standalone output bundles the Node server for Docker / Cloud Run
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // Prevent Next from using the wrong monorepo root (parent package-lock.json)
  outputFileTracingRoot: path.join(__dirname),
  // The in-app migrator reads aws/migrations.sql at runtime, so it must be bundled with these functions.
  outputFileTracingIncludes: {
    "/api/admin/migrate": ["./aws/schema.sql", "./aws/migrations.sql"],
    "/api/cron/agents": ["./aws/schema.sql", "./aws/migrations.sql"],
  },
  serverExternalPackages: ["pdf-parse", "pg", "@aws/aurora-dsql-node-postgres-connector"],
  experimental: {
    serverActions: { bodySizeLimit: "20mb" },
    // src/proxy.ts runs before the API routes, and Next cuts what it passes on at 10 MB unless told otherwise. The largest
    // upload a screen allows is a home application: four files of 8 MB. The rest is room for the form around them. Each
    // route still applies its own, usually smaller, limit.
    proxyClientMaxBodySize: "33mb",
  },
  async headers() {
    const env = {
      isDev: process.env.NODE_ENV !== "production",
      supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
      cspEnforce: process.env.CSP_ENFORCE === "1",
      turnstile: Boolean(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY),
    };
    return [
      // Public embeddable surfaces (portal, booking, widget script) may be framed anywhere.
      ...EMBEDDABLE_ROUTE_SOURCES.map((source) => ({
        source,
        headers: buildSecurityHeaders({ ...env, embeddable: true }),
      })),
      // Everything else: deny framing. Published sites (/w/) send their own, stricter headers from the route.
      {
        source: "/((?!p/|book/|f/|w/|api/leads/widget/|widget-demo|api/widget).*)",
        headers: buildSecurityHeaders({ ...env, embeddable: false }),
      },
    ];
  },
};

export default nextConfig;
