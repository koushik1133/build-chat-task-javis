"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, FileUp, Loader2, Trash2, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Banner, Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Textarea } from "@/components/ui/input";
import { PageContainer } from "@/components/page-container";
import { NotificationBell } from "@/components/notification-bell";
import { timeAgo } from "@/lib/utils";
import { ART_DIRECTIONS } from "@/lib/studio/art-direction";
import { composeSpec } from "@/lib/studio/compose";
import type { BusinessData } from "@/lib/studio/data-types";
import { renderSite } from "@/lib/studio/render";
import { ART_DIRECTION_IDS, type ArtDirectionId } from "@/lib/studio/spec";
import { deleteSite, generateSite, listSites, readResume, type SiteSummary } from "./api";
import { iconButtonCls } from "./fields";
import { Thumbnail } from "./preview";
import { noticeKey } from "./notice";
import { foundSummary, pickDirections } from "./spec-edit";
import { siteNames } from "./site-names";

const NOTES_MAX = 1500;

function sample(data: BusinessData, id: ArtDirectionId, origin: string): string {
  try {
    return renderSite(composeSpec(data, { artDirection: id }), data, { appOrigin: origin, siteId: "sample", mode: "preview" });
  } catch {
    return "";
  }
}

export function StudioStart({ data, aiReady, canEdit }: { data: BusinessData; aiReady: boolean; canEdit: boolean }) {
  const router = useRouter();
  const [origin, setOrigin] = useState("");
  const [sites, setSites] = useState<SiteSummary[] | null>(null);
  const [sitesError, setSitesError] = useState("");
  const [version, setVersion] = useState(0);
  const suggested = useMemo(() => pickDirections(data), [data]);
  const [direction, setDirection] = useState<ArtDirectionId>(suggested[0]);
  const [showAll, setShowAll] = useState(false);
  const [notes, setNotes] = useState("");
  const [includeTeam, setIncludeTeam] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const { found, missing } = useMemo(() => foundSummary(data), [data]);
  const names = useMemo(() => siteNames(sites ?? []), [sites]);

  useEffect(() => setOrigin(window.location.origin), []);

  useEffect(() => {
    let alive = true;
    setSitesError("");
    listSites()
      .then((s) => alive && setSites(s))
      .catch((e: Error) => alive && setSitesError(e.message));
    return () => {
      alive = false;
    };
  }, [version]);

  const shown = showAll ? [...suggested, ...ART_DIRECTION_IDS.filter((id) => !suggested.includes(id))] : suggested;
  // A chosen style stays visible after the list is folded again.
  const cards = shown.includes(direction) ? shown : [...shown, direction];
  const cardKey = cards.join();
  const samples = useMemo(() => (origin ? Object.fromEntries(cards.map((id) => [id, sample(data, id, origin)])) : {}), [data, origin, cardKey]); // eslint-disable-line react-hooks/exhaustive-deps

  async function create() {
    setCreating(true);
    setError("");
    try {
      const { siteId, notice } = await generateSite({ artDirection: direction, notes: notes.trim() || undefined, includeTeam });
      if (notice) sessionStorage.setItem(noticeKey(siteId), notice);
      router.push(`/build/${siteId}`);
    } catch (e) {
      setError((e as Error).message);
      setCreating(false);
    }
  }

  async function remove(site: SiteSummary) {
    if (!(await confirmDialog({ title: `Delete "${names.get(site.id) ?? site.title}"?`, body: "The site, its versions and its public link are removed. This cannot be undone.", confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      await deleteSite(site.id);
      setVersion((v) => v + 1);
    } catch (e) {
      setSitesError((e as Error).message);
    }
  }

  return (
    <PageContainer
      wide
      title="AI Studio"
      description="A website built from what your workspace already knows. Pick a style, then change anything."
      actions={<NotificationBell />}
    >
      <div className="space-y-10">
        {(sites === null || sites.length > 0 || sitesError) && (
          <section aria-labelledby="studio-sites">
            <h2 id="studio-sites" className="mb-3 text-sm font-semibold">
              Your sites
            </h2>
            {sitesError ? (
              <ErrorState message={sitesError} onRetry={() => setVersion((v) => v + 1)} />
            ) : sites === null ? (
              <SkeletonList count={2} itemClassName="h-14" label="Loading your sites" />
            ) : (
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {sites.map((s) => (
                  <li key={s.id} className="flex items-center gap-1 rounded-lg border border-border bg-card pe-1">
                    <Link href={`/build/${s.id}`} className="min-w-0 flex-1 rounded-lg px-3 py-2.5 hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                      <span className="block truncate text-sm font-medium">{names.get(s.id)}</span>
                      <span className="block text-xs text-muted-foreground">
                        {Object.hasOwn(ART_DIRECTIONS, s.persona ?? "") ? `${ART_DIRECTIONS[s.persona as ArtDirectionId].label} · ` : ""}
                        Edited {timeAgo(s.updated_at)}
                        {s.published_slug ? " · published" : ""}
                      </span>
                    </Link>
                    {canEdit && (
                      <button type="button" className={iconButtonCls} aria-label={`Delete ${names.get(s.id)}`} onClick={() => void remove(s)}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {!canEdit ? (
          <Empty title="You can view sites but not create them" text="Ask a workspace owner for edit access to AI Studio." />
        ) : (
          <>
            {!aiReady && (
              <Banner tone="info" className="mb-0">
                No AI key is set up, so your site is written from your business details as they are. You can edit everything by hand, and simple changes such as colours and sections also work by chat.
              </Banner>
            )}

            <section aria-labelledby="studio-found">
              <h2 id="studio-found" className="text-sm font-semibold">
                1. What we found
              </h2>
              <p className="mb-3 text-xs text-muted-foreground">This goes on your site. Nothing is made up.</p>
              <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
                <dl className="grid content-start gap-x-4 gap-y-2 rounded-xl border border-border bg-card p-4 sm:grid-cols-2">
                  {found.map((f) => (
                    <div key={f.label} className="min-w-0">
                      <dt className="flex items-center gap-1 text-xs text-muted-foreground">
                        <Check className="h-3 w-3 text-emerald-600" aria-hidden /> {f.label}
                      </dt>
                      <dd className="text-sm [overflow-wrap:anywhere]">
                        {f.label === "Brand colour" && <span aria-hidden className="me-1.5 inline-block h-3 w-3 rounded-full border border-border align-middle" style={{ background: f.value }} />}
                        {f.value}
                      </dd>
                    </div>
                  ))}
                </dl>
                <div className="space-y-3">
                  {missing.length > 0 && (
                    <div className="rounded-xl border border-dashed border-border p-3">
                      <p className="mb-1 text-xs font-medium">Would make it better</p>
                      <ul className="space-y-1 text-xs">
                        {missing.map((m) => (
                          <li key={m.label}>
                            {m.href ? (
                              <Link href={m.href} className="underline underline-offset-2">
                                {m.label}
                              </Link>
                            ) : (
                              m.label
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <Field label="Anything to add? (optional)" hint={aiReady ? "What makes you different, who you serve, the tone you want." : "Used by the AI writer, which is not set up yet."}>
                    <Textarea rows={4} value={notes} maxLength={NOTES_MAX} disabled={!aiReady} onChange={(e) => setNotes(e.target.value)} />
                  </Field>
                  {aiReady && <ResumeImport onText={(t) => setNotes((n) => [n, t].filter(Boolean).join("\n\n").slice(0, NOTES_MAX))} />}
                  {data.team.length > 0 && (
                    <Checkbox
                      label={`Show my team (${data.team.length}). Their names and job titles become public.`}
                      checked={includeTeam}
                      onChange={(e) => setIncludeTeam(e.target.checked)}
                    />
                  )}
                </div>
              </div>
            </section>

            <section aria-labelledby="studio-style">
              <h2 id="studio-style" className="text-sm font-semibold">
                2. Pick a style
              </h2>
              <p className="mb-3 text-xs text-muted-foreground">Previews use your details. You can change style later without losing your words.</p>
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {cards.map((id) => {
                  const style = ART_DIRECTIONS[id];
                  const active = direction === id;
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        aria-pressed={active}
                        onClick={() => setDirection(id)}
                        className={`block h-full w-full overflow-hidden rounded-xl border text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${active ? "border-primary ring-2 ring-primary" : "border-border hover:border-primary/50"}`}
                      >
                        <Thumbnail html={samples[id] ?? ""} />
                        <span className="block border-t border-border bg-card p-3">
                          <span className="flex items-center gap-1.5 text-sm font-medium">
                            {active && <Check className="h-4 w-4 text-primary" aria-hidden />}
                            {style.label}
                            {id === suggested[0] && <span className="ms-auto rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium">Suggested</span>}
                          </span>
                          <span className="mt-0.5 block text-xs text-muted-foreground">{style.feel}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <Button type="button" variant="ghost" size="sm" touch className="mt-2" aria-expanded={showAll} onClick={() => setShowAll((v) => !v)}>
                {showAll ? "Show fewer styles" : "Show more styles"}
              </Button>
            </section>

            <div className="sticky -bottom-5 z-10 -mx-4 border-t border-border bg-background px-4 py-3 sm:-bottom-7 sm:mx-0 sm:rounded-t-xl sm:border sm:border-b-0 lg:-bottom-8">
              {error && (
                <Banner tone="error" className="mb-2" onDismiss={() => setError("")}>
                  {error}
                </Banner>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground" role="status">
                  {creating ? (aiReady ? "Writing your site. This can take up to a minute." : "Putting your site together.") : `Style: ${ART_DIRECTIONS[direction].label}`}
                </p>
                <Button type="button" touch size="lg" disabled={creating} onClick={() => void create()}>
                  {creating ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Wand2 className="h-4 w-4" aria-hidden />}
                  {creating ? "Creating…" : "Create my site"}
                </Button>
              </div>
            </div>
          </>
        )}
      </div>
    </PageContainer>
  );
}

/** Turn a résumé or profile PDF into notes for the writer. */
function ResumeImport({ onText }: { onText: (t: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function read(file: File) {
    setBusy(true);
    setMessage("");
    try {
      const text = await readResume(file);
      if (!text) throw new Error("Nothing useful could be read from that PDF.");
      onText(text);
      setMessage("Added to your notes. Check them before creating.");
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }

  return (
    <div>
      <input ref={input} type="file" accept="application/pdf,.pdf" className="sr-only" tabIndex={-1} aria-hidden aria-label="Résumé or profile PDF" onChange={(e) => e.target.files?.[0] && void read(e.target.files[0])} />
      <Button type="button" size="sm" variant="outline" touch disabled={busy} onClick={() => input.current?.click()}>
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <FileUp className="h-3.5 w-3.5" aria-hidden />}
        {busy ? "Reading…" : "Add from a résumé or profile (PDF)"}
      </Button>
      <p className="mt-1 text-xs text-muted-foreground" role="status">
        {message}
      </p>
    </div>
  );
}
