"use client";

import { useState } from "react";
import { Check, Copy, Download, ExternalLink, Globe, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog } from "@/components/ui/dialog";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input } from "@/components/ui/input";
import { SLUG_RE } from "@/lib/studio/spec";
import { exportToGithub, publishSite, unpublishSite } from "./api";

export function toSlug(value: string): string {
  return (
    value
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "") || "my-site"
  );
}

export function PublishDialog({
  siteId,
  title,
  publishedSlug,
  stale,
  prepare,
  onPublished,
  onDownload,
  onClose,
}: {
  siteId: string;
  title: string;
  publishedSlug: string | null;
  /** The draft differs from what visitors see. */
  stale: boolean;
  /** Save anything unsaved first. Returns false when the draft cannot be saved. */
  prepare: () => Promise<boolean>;
  onPublished: (slug: string | null) => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  const [slug, setSlug] = useState(publishedSlug ?? toSlug(title));
  const [busy, setBusy] = useState<"publish" | "unpublish" | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [copied, setCopied] = useState(false);
  const link = publishedSlug ? `${window.location.origin}/w/${publishedSlug}` : null;
  const valid = SLUG_RE.test(slug);

  async function publish() {
    setBusy("publish");
    setError("");
    setDone(false);
    try {
      if (!(await prepare())) throw new Error("Fix the problems shown in the editor, then publish.");
      const result = await publishSite(siteId, slug);
      onPublished(result.slug);
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function unpublish() {
    if (!(await confirmDialog({ title: "Take the site offline?", body: "The public link stops working. Your draft stays.", confirmLabel: "Unpublish", tone: "danger" }))) return;
    setBusy("unpublish");
    setError("");
    setDone(false);
    try {
      await unpublishSite(siteId);
      onPublished(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Copying is blocked in this browser. Select the link and copy it.");
    }
  }

  return (
    <Dialog title="Publish" description="Put your site on a public link you can share." onClose={onClose}>
      <div className="space-y-4">
        {link && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3">
            <p className="flex items-center gap-1.5 text-sm font-medium" role="status">
              <Globe className="h-4 w-4" aria-hidden /> {done ? "Published" : "Your site is live"}
            </p>
            <a href={link} target="_blank" rel="noreferrer" className="mt-1 block text-sm underline [overflow-wrap:anywhere]">
              {link}
            </a>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" touch onClick={() => void copy()}>
                {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
                {copied ? "Copied" : "Copy link"}
              </Button>
              <Button asChild size="sm" variant="outline" touch>
                <a href={link} target="_blank" rel="noreferrer">
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden /> Open
                </a>
              </Button>
              <Button type="button" size="sm" variant="ghost" touch disabled={busy !== null} onClick={() => void unpublish()}>
                {busy === "unpublish" && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />} Unpublish
              </Button>
            </div>
            {stale && !done && <p className="mt-2 text-xs">You have changes that visitors cannot see yet.</p>}
          </div>
        )}

        <Field label="Link name" hint={`${window.location.origin}/w/${slug || "your-name"}`} error={valid ? null : "Use lowercase letters, numbers and hyphens, up to 40."}>
          <Input value={slug} maxLength={40} autoCapitalize="none" spellCheck={false} onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))} />
        </Field>

        {error && <Banner tone="error" className="mb-0">{error}</Banner>}

        <Button type="button" touch className="w-full" disabled={!valid || busy !== null} onClick={() => void publish()}>
          {busy === "publish" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          {busy === "publish" ? "Publishing…" : publishedSlug ? "Publish latest changes" : "Publish"}
        </Button>

        <div className="space-y-2 border-t border-border pt-3">
          <Button type="button" variant="outline" size="sm" touch onClick={onDownload}>
            <Download className="h-3.5 w-3.5" aria-hidden /> Download the HTML file
          </Button>
          <GithubExport siteId={siteId} defaultName={toSlug(title)} prepare={prepare} />
        </div>
      </div>
    </Dialog>
  );
}

/** Optional: keep a copy in the owner's own GitHub account. The token is used once and never stored. */
function GithubExport({ siteId, defaultName, prepare }: { siteId: string; defaultName: string; prepare: () => Promise<boolean> }) {
  const [repo, setRepo] = useState(defaultName);
  const [token, setToken] = useState("");
  const [pages, setPages] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ repoUrl: string; pagesUrl?: string } | null>(null);

  async function run() {
    setBusy(true);
    setError("");
    setResult(null);
    try {
      if (!(await prepare())) throw new Error("Fix the problems shown in the editor first.");
      setResult(await exportToGithub(siteId, { repoName: repo.trim(), githubToken: token.trim(), enablePages: pages }));
      setToken("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="rounded-lg border border-border">
      <summary className="min-h-11 cursor-pointer px-3 py-2.5 text-sm font-medium">Copy to GitHub (optional)</summary>
      <form
        className="space-y-3 border-t border-border p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <Field label="New repository name" hint="A public repository is created in your account.">
          <Input value={repo} maxLength={100} onChange={(e) => setRepo(e.target.value.replace(/[^A-Za-z0-9._-]/g, "-"))} />
        </Field>
        <Field label="Your GitHub access token" hint="Needs the repo scope. It is used for this export only and is not saved.">
          <Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
        </Field>
        <Checkbox label="Also turn on GitHub Pages" checked={pages} onChange={(e) => setPages(e.target.checked)} />
        {error && <Banner tone="error" className="mb-0">{error}</Banner>}
        {result && (
          <Banner tone="success" className="mb-0">
            Copied.{" "}
            <a href={result.repoUrl} target="_blank" rel="noreferrer" className="underline">
              Open the repository
            </a>
            {result.pagesUrl && (
              <>
                {" "}
                or the{" "}
                <a href={result.pagesUrl} target="_blank" rel="noreferrer" className="underline">
                  Pages site
                </a>{" "}
                (ready in a minute)
              </>
            )}
            .
          </Banner>
        )}
        <Button type="submit" size="sm" variant="outline" touch disabled={busy || !repo.trim() || !token.trim()}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
          {busy ? "Copying…" : "Copy to GitHub"}
        </Button>
      </form>
    </details>
  );
}
