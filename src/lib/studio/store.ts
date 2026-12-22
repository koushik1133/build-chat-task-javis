/** Turning a spec into the stored page, and the few things every writer of `sites.html` must keep. Server only. */
import { query, queryOne } from "@/lib/dsql";
import { appOrigin } from "@/lib/share-tokens";
import type { BusinessData } from "./data-types";
import { renderSite } from "./render";
import type { SiteSpec } from "./spec";

export function siteOrigin(fallbackUrl?: string): string {
  try {
    return new URL(appOrigin()).origin;
  } catch {
    return new URL(fallbackUrl ?? "http://localhost:3000").origin;
  }
}

export function renderStored(spec: SiteSpec, data: BusinessData, siteId: string, mode: "hosted" | "export" = "hosted"): string {
  return renderSite(spec, data, { appOrigin: siteOrigin(), siteId, mode });
}

/**
 * The chat widget is added to `sites.html` from the widget settings. A re-render must not quietly uninstall it, and
 * restoring an older version must not bring back one that was since removed.
 */
export function keepWidget(previous: string | null | undefined, next: string, siteId: string): string {
  const installed = (html: string) => html.includes("/api/widget.js") && html.includes(`data-site="${siteId}"`);
  if (!previous) return next;
  if (!installed(previous)) return installed(next) ? next.replace(/<script[^>]*\/api\/widget\.js[^>]*><\/script>\s*/gi, "") : next;
  if (installed(next)) return next;
  const tag = `<script async src="${siteOrigin()}/api/widget.js" data-site="${siteId}"></script>`;
  const at = next.lastIndexOf("</body>");
  return at >= 0 ? `${next.slice(0, at)}${tag}${next.slice(at)}` : next + tag;
}

/** Whether a stored page needs script to work: an older free-form page, or one with the widget. */
export function needsScripts(html: string): boolean {
  if (/<script[\s/>]/i.test(html)) return true;
  // Attribute values are emptied first: a business description that mentions "onerror=" is text, not a handler.
  return /<[a-z][^<>]*\son[a-z]+\s*=/i.test(html.replace(/=\s*(?:"[^"]*"|'[^']*')/g, '=""'));
}

export interface Version {
  siteId: string;
  userId: string;
  html: string;
  /** Null for an older free-form page. */
  spec: SiteSpec | null;
  source: "initial" | "refine" | "feature" | "manual";
  prompt: string;
}

/** Keep a copy in the history. */
export async function addRevision(v: Version): Promise<void> {
  await query(
    `INSERT INTO site_revisions (site_id, user_id, source, prompt, html, spec) VALUES ($1, $2, $3, $4, $5, $6)`,
    [v.siteId, v.userId, v.source, v.prompt.slice(0, 2000), v.html, v.spec ? JSON.stringify(v.spec) : null],
  );
}

/** Store a new draft and keep a copy in the history. The public page does not change until it is published. */
export async function saveVersion(v: Version): Promise<void> {
  await query(
    `UPDATE sites SET html = $1, spec = $2, title = COALESCE($3, title), updated_at = NOW() WHERE id = $4 AND user_id = $5`,
    [v.html, v.spec ? JSON.stringify(v.spec) : null, v.spec?.meta.name ?? null, v.siteId, v.userId],
  );
  await addRevision(v);
}

export interface SiteRow {
  id: string;
  title: string;
  html: string;
  spec: string | null;
}

export async function ownSite(siteId: string, userId: string): Promise<SiteRow | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(siteId)) return null;
  return queryOne<SiteRow>(`SELECT id, title, html, spec FROM sites WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`, [siteId, userId]);
}
