/** Every call the Studio screens make. The request and reply shapes of the build routes are written down only here. */
import { parseStoredSpec, SiteSpecSchema, type ArtDirectionId, type SiteSpec } from "@/lib/studio/spec";
import { requestJson, StudioError } from "./request";

export interface SiteSummary {
  id: string;
  title: string;
  updated_at: string;
  created_at?: string;
  /** The style the site was made in. Older sites may hold something else here. */
  persona?: string | null;
  published_slug?: string | null;
}

export interface StudioSite {
  id: string;
  title: string;
  html: string;
  /** Null for a site made before the current builder. */
  spec: SiteSpec | null;
  publishedSlug: string | null;
  publishedAt: string | null;
  updatedAt: string | null;
}

export interface Suggestion {
  title: string;
  why: string;
}

export interface Issue {
  severity: "low" | "medium" | "high";
  title: string;
  explain: string;
  fix: string;
}

export interface Change {
  changed: boolean;
  /** Something the owner should be told, in the server's words. */
  notice?: string;
}

type Body = Record<string, unknown>;
const text = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const notice = (b: Body): string | undefined => text(b.notice) ?? text(b.message) ?? undefined;
const sitePath = (id: string) => `/api/build/sites/${encodeURIComponent(id)}`;

export function readSpec(value: unknown): SiteSpec | null {
  if (typeof value === "string") return parseStoredSpec(value);
  const parsed = SiteSpecSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function readSite(raw: Body): StudioSite {
  return {
    id: String(raw.id),
    title: text(raw.title) ?? "Untitled site",
    html: typeof raw.html === "string" ? raw.html : "",
    spec: readSpec(raw.spec),
    publishedSlug: text(raw.published_slug) ?? text(raw.publishedSlug),
    publishedAt: text(raw.published_at) ?? text(raw.publishedAt),
    updatedAt: text(raw.updated_at) ?? text(raw.updatedAt),
  };
}

export async function listSites(): Promise<SiteSummary[]> {
  return list<SiteSummary>((await requestJson<Body>("/api/build/sites")).sites);
}

export async function getSite(id: string): Promise<StudioSite> {
  const body = await requestJson<Body>(sitePath(id), { cache: "no-store" });
  if (!body.site) throw new StudioError("This site could not be found.", 404);
  return readSite(body.site as Body);
}

export async function deleteSite(id: string): Promise<void> {
  await requestJson(sitePath(id), { method: "DELETE" });
}

export async function generateSite(input: { artDirection: ArtDirectionId; notes?: string; includeTeam?: boolean }): Promise<{ siteId: string; notice?: string }> {
  const body = await requestJson<Body>("/api/build/generate", { method: "POST", json: input });
  const siteId = text(body.siteId);
  if (!siteId) throw new StudioError("The site was not created. Try again.", 500);
  return { siteId, notice: notice(body) };
}

/** Make a new design for a site made the previous way. It is added as a new version. */
export async function rebuildSite(siteId: string, artDirection: ArtDirectionId): Promise<void> {
  await requestJson("/api/build/generate", { method: "POST", json: { siteId, artDirection } });
}

export async function refineSite(siteId: string, instruction: string): Promise<Change> {
  const body = await requestJson<Body>("/api/build/refine", { method: "POST", json: { siteId, instruction, source: "refine" } });
  return { changed: body.changed !== false, notice: notice(body) };
}

export async function saveSpec(siteId: string, spec: SiteSpec): Promise<void> {
  await requestJson("/api/build/save", { method: "POST", json: { siteId, spec } });
}

/** Older sites only: the owner edited text directly in the page. */
export async function saveHtml(siteId: string, html: string): Promise<void> {
  await requestJson("/api/build/save", { method: "POST", json: { siteId, html } });
}

export async function getHistory(siteId: string) {
  return list<{ id: string; source: string; prompt: string | null; created_at: string }>((await requestJson<Body>(`${sitePath(siteId)}/history`)).revisions);
}

export async function revertSite(siteId: string, revisionId: string): Promise<void> {
  await requestJson(`${sitePath(siteId)}/revert`, { method: "POST", json: { revisionId } });
}

export async function publishSite(siteId: string, slug: string): Promise<{ slug: string }> {
  const body = await requestJson<Body>(`${sitePath(siteId)}/publish`, { method: "POST", json: { slug } });
  return { slug: text(body.slug) ?? slug };
}

export async function unpublishSite(siteId: string): Promise<void> {
  await requestJson(`${sitePath(siteId)}/publish`, { method: "DELETE" });
}

export async function exportToGithub(siteId: string, input: { repoName: string; githubToken: string; enablePages: boolean }): Promise<{ repoUrl: string; pagesUrl?: string }> {
  const body = await requestJson<Body>(`${sitePath(siteId)}/publish`, { method: "POST", json: input });
  const repoUrl = text(body.repoUrl);
  if (!repoUrl) throw new StudioError("GitHub did not confirm the copy. Check your repositories before trying again.", 502);
  return { repoUrl, pagesUrl: text(body.pagesUrl) ?? undefined };
}

export async function readResume(file: File): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  const body = await requestJson<Body>("/api/build/resume", { method: "POST", body: form });
  const p = (body.profile ?? {}) as { name?: string; role?: string; shortBio?: string; skills?: string[]; projects?: { title?: string }[] };
  return [
    [p.name, p.role].filter(Boolean).join(", "),
    p.shortBio,
    p.skills?.length ? `Skills: ${p.skills.slice(0, 12).join(", ")}` : "",
    p.projects?.length ? `Projects: ${p.projects.slice(0, 6).map((x) => x.title).filter(Boolean).join("; ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function suggestFeatures(siteId: string): Promise<Suggestion[]> {
  return list<Suggestion>((await requestJson<Body>("/api/build/suggest", { method: "POST", json: { siteId } })).features).filter((f) => f && f.title);
}

export async function reviewSite(siteId: string): Promise<Issue[]> {
  return list<Issue>((await requestJson<Body>("/api/build/security", { method: "POST", json: { siteId } })).issues).filter((i) => i && i.title);
}
