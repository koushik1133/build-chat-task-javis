#!/usr/bin/env node
/**
 * KernelHub plan overrides (support / enterprise exceptions). No UI by design.
 *
 *   node scripts/plan-override.mjs show   <dataId>
 *   node scripts/plan-override.mjs set    <dataId> --reason "Pilot customer" [--plan scale]
 *                                         [--limit contacts=100000 --limit seats=unlimited ...]
 *                                         [--feature sso_scim=true --feature white_label=false ...]
 *   node scripts/plan-override.mjs clear  <dataId>
 *
 * <dataId> is the organisation's owner_user_id (the user_id on every table).
 * Limits: seats, child_workspaces, contacts, ai_credits_included_per_month,
 * storage_mb, api_rate_limit_per_min, api_keys ("unlimited" = no cap).
 * Features: automations_v2, marketplace_publish, sso_scim, white_label,
 * accounting_sync, advanced_reports, webchat_widget, voice_campaigns,
 * custom_domain, priority_support.
 * Connects with the same env as scripts/run-migrations.mjs (the environment, else .env.local), under the same rule:
 * the host is printed first, and one that is not localhost or 127.0.0.1 is used only with --remote.
 */
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import { databaseTarget, loadEnvFile } from "./db-target.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Where the host came from is printed with it, so a forgotten .env.local is not a surprise.
const hostFrom = loadEnvFile(join(ROOT, ".env.local"));

const PLANS = ["free", "starter", "growth", "scale", "enterprise"];
const LIMITS = ["seats", "child_workspaces", "contacts", "ai_credits_included_per_month", "storage_mb", "api_rate_limit_per_min", "api_keys"];
const FEATURES = ["automations_v2", "marketplace_publish", "sso_scim", "white_label", "accounting_sync", "advanced_reports", "webchat_widget", "voice_campaigns", "custom_domain", "priority_support"];

function usage(msg) {
  if (msg) console.error(`error: ${msg}\n`);
  console.error(readFileSync(new URL(import.meta.url), "utf8").split("*/")[0].replace(/^#!.*\n/, ""));
  process.exit(1);
}

const allowRemote = process.argv.includes("--remote");
const [cmd, dataId, ...rest] = process.argv.slice(2).filter((a) => a !== "--remote");
if (!["show", "set", "clear"].includes(cmd ?? "") || !dataId) usage();

const opts = { limits: {}, features: {}, plan: undefined, reason: undefined };
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  const v = rest[++i];
  if (v === undefined) usage(`missing value for ${a}`);
  if (a === "--plan") {
    if (!PLANS.includes(v)) usage(`unknown plan ${v}`);
    opts.plan = v;
  } else if (a === "--reason") opts.reason = v;
  else if (a === "--limit") {
    const [k, raw] = v.split("=");
    if (!LIMITS.includes(k)) usage(`unknown limit ${k}`);
    if (raw === "unlimited") opts.limits[k] = null;
    else if (/^\d+$/.test(raw ?? "")) opts.limits[k] = Number(raw);
    else usage(`bad value for ${k}`);
  } else if (a === "--feature") {
    const [k, raw] = v.split("=");
    if (!FEATURES.includes(k)) usage(`unknown feature ${k}`);
    if (raw !== "true" && raw !== "false") usage(`feature ${k} must be true or false`);
    opts.features[k] = raw === "true";
  } else usage(`unknown flag ${a}`);
}

const db = databaseTarget();
if (!db) usage("no database is set: add DATABASE_URL or DSQL_ENDPOINT");
if (cmd === "set" && !opts.reason) usage("--reason is required");
console.log(`Database host: ${db.host} (${db.local ? "local Postgres" : "NOT local"}, from ${hostFrom})`);
if (!db.local && !allowRemote) {
  console.error("✗ That is not a local database, so nothing was read or changed. To use it, run again with --remote");
  process.exit(1);
}
const { default: pg } = await import("pg");
const config = await db.config();
const client = new pg.Client(db.plain ? config : { ...config, ssl: { rejectUnauthorized: true } });
await client.connect();
try {
  if (cmd === "show") {
    const r = await client.query("SELECT * FROM plan_overrides WHERE user_id = $1", [dataId]);
    console.log(r.rows[0] ?? "no override");
  } else if (cmd === "clear") {
    const r = await client.query("DELETE FROM plan_overrides WHERE user_id = $1", [dataId]);
    console.log(`cleared (${r.rowCount})`);
  } else {
    const ent = {};
    if (opts.plan) ent.plan_key = opts.plan;
    if (Object.keys(opts.limits).length) ent.limits = opts.limits;
    if (Object.keys(opts.features).length) ent.features = opts.features;
    await client.query(
      `INSERT INTO plan_overrides (user_id, entitlements, reason, created_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET entitlements = EXCLUDED.entitlements, reason = EXCLUDED.reason, created_by = EXCLUDED.created_by, created_at = NOW()`,
      [dataId, JSON.stringify(ent), opts.reason, process.env.USER ?? "cli"]
    );
    console.log("override saved:", JSON.stringify(ent));
  }
} finally {
  await client.end();
}
