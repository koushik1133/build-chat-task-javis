"use client";

import { useOrigin } from "@/lib/use-origin";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Briefcase, Check, Copy, Pencil, Plus, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill, type Tone } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { useDebouncedValue } from "@/components/ui/hooks";
import { PageContainer } from "@/components/page-container";
import { api } from "@/components/finance/shared";
import { cn } from "@/lib/utils";
import { EMPLOYMENT_LABELS, REJECTED_STAGE, HIRED_STAGE, salaryLabel, type ApplicationDTO, type CandidateDTO, type PostingDTO } from "@/lib/recruiting/types";
import { PostingDialog, type RecruitingMeta } from "./posting-dialog";
import { CandidateDrawer } from "./candidate-drawer";
import { AddCandidateDialog } from "./add-candidate-dialog";

type Notice = { tone: "success" | "error"; text: string };
const POSTING_TONE: Record<string, Tone> = { draft: "neutral", open: "success", closed: "warning" };

export default function RecruitingPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Recruiting"><Loading label="Loading recruiting…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const origin = useOrigin();
  const router = useRouter();
  const search = useSearchParams();
  const selected = search.get("posting");
  const openApp = search.get("application");
  const [postings, setPostings] = useState<PostingDTO[] | null>(null);
  const [meta, setMeta] = useState<RecruitingMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [editing, setEditing] = useState<PostingDTO | "new" | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [p, m] = await Promise.all([api<{ postings: PostingDTO[] }>("/api/recruiting/postings"), api<RecruitingMeta>("/api/recruiting/meta")]);
      setPostings(p.postings);
      setMeta(m);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load recruiting");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const go = (params: Record<string, string | null>) => {
    const sp = new URLSearchParams(search.toString());
    for (const [k, v] of Object.entries(params)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    const qs = sp.toString();
    router.replace(qs ? `/recruiting?${qs}` : "/recruiting");
  };

  const current = postings?.find((p) => p.id === selected) ?? null;
  const careersUrl = meta?.careers_slug && origin ? `${origin}/careers/${meta.careers_slug}` : null;

  async function copyCareers() {
    if (!careersUrl) return;
    try {
      await navigator.clipboard.writeText(careersUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setNotice({ tone: "error", text: "Could not copy the link" });
    }
  }

  return (
    <PageContainer
      wide
      title="Recruiting"
      description="Post jobs, take applications on your careers page, interview and score candidates, and send offers to sign."
      icon={<Briefcase className="h-5 w-5" aria-hidden />}
      actions={
        <div className="flex flex-wrap gap-2">
          {careersUrl && (
            <Button variant="outline" touch onClick={() => void copyCareers()} title="Copy the link to your public careers page">
              {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? "Link copied" : "Copy careers link"}
            </Button>
          )}
          {meta?.can_manage && (
            <Button touch onClick={() => setEditing("new")}>
              <Plus className="h-4 w-4" aria-hidden /> New posting
            </Button>
          )}
        </div>
      }
    >
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !postings || !meta ? (
        <Loading label="Loading postings…" />
      ) : postings.length === 0 ? (
        <Empty icon={<Briefcase className="h-5 w-5" aria-hidden />} title="No job postings yet" text="Create a posting, open it, and share your careers page." action={meta.can_manage ? <Button data-creates touch onClick={() => setEditing("new")}>Create a posting</Button> : undefined} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <nav aria-label="Job postings" className="min-w-0">
            <ul className="space-y-2">
              {postings.map((p) => {
                const total = Object.values(p.counts ?? {}).reduce((a, b) => a + b, 0);
                const active = p.id === selected;
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => go({ posting: p.id, application: null })}
                      aria-current={active ? "true" : undefined}
                      className={cn("w-full rounded-lg border p-3 text-start transition-colors hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none", active ? "border-primary bg-secondary/40" : "border-border bg-card")}
                    >
                      <span className="flex items-start justify-between gap-2">
                        <span className="min-w-0">
                          <span className="block truncate font-medium">{p.title}</span>
                          <span className="block truncate text-xs text-muted-foreground">{[p.department, p.location, EMPLOYMENT_LABELS[p.employment_type]].filter(Boolean).join(" · ")}</span>
                        </span>
                        <StatusPill status={p.status} map={POSTING_TONE} />
                      </span>
                      <span className="mt-1 block text-xs text-muted-foreground">{total} application{total === 1 ? "" : "s"}{!p.is_public ? " · internal" : ""}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>
          <section aria-label="Pipeline" className="min-w-0">
            {current ? (
              <Pipeline key={current.id} posting={current} meta={meta} openApp={openApp} onOpen={(id) => go({ application: id })} onEdit={() => setEditing(current)} notify={setNotice} onChanged={() => void load()} />
            ) : (
              <CandidateSearch onOpen={(postingId, appId) => go({ posting: postingId, application: appId })} />
            )}
          </section>
        </div>
      )}
      {editing && meta && (
        <PostingDialog
          posting={editing === "new" ? null : editing}
          meta={meta}
          onClose={() => setEditing(null)}
          onSaved={(p) => {
            setEditing(null);
            setNotice({ tone: "success", text: "Posting saved." });
            void load();
            go({ posting: p.id });
          }}
        />
      )}
      {openApp && meta && (
        <CandidateDrawer
          applicationId={openApp}
          meta={meta}
          onClose={() => go({ application: null })}
          onChanged={() => void load()}
        />
      )}
    </PageContainer>
  );
}

/* ───────────────────────────── Pipeline (kanban) ───────────────────────────── */

function Pipeline({ posting, meta, openApp, onOpen, onEdit, notify, onChanged }: { posting: PostingDTO; meta: RecruitingMeta; openApp: string | null; onOpen: (id: string) => void; onEdit: () => void; notify: (n: Notice) => void; onChanged: () => void }) {
  const [apps, setApps] = useState<ApplicationDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [showRejected, setShowRejected] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ applications: ApplicationDTO[] }>(`/api/recruiting/postings/${posting.id}`);
      setApps(r.applications);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load applications");
    }
  }, [posting.id]);
  useEffect(() => {
    void load();
  }, [load, openApp]);

  async function move(app: ApplicationDTO, stage: string) {
    if (stage === app.stage) return;
    if (stage === REJECTED_STAGE || stage === HIRED_STAGE) {
      // Rejections need a reason and hires go through the offer/hire flow: open the drawer.
      onOpen(app.id);
      return;
    }
    setBusy(app.id);
    try {
      await api(`/api/recruiting/applications/${app.id}/stage`, { method: "POST", body: JSON.stringify({ stage }) });
      notify({ tone: "success", text: `${app.candidate_name} moved to ${posting.stages.find((s) => s.key === stage)?.label ?? stage}.` });
      await load();
      onChanged();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Could not move the candidate" });
    } finally {
      setBusy(null);
    }
  }

  const columns = useMemo(() => posting.stages.filter((s) => showRejected || s.key !== REJECTED_STAGE), [posting.stages, showRejected]);
  const salary = salaryLabel(posting);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-border bg-card p-4">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">{posting.title}</h2>
          <p className="text-sm text-muted-foreground">{[posting.department, posting.location, posting.remote ? "Remote" : null, salary].filter(Boolean).join(" · ") || "—"}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" touch onClick={() => setShowRejected((v) => !v)} aria-pressed={showRejected}>
            {showRejected ? "Hide rejected" : "Show rejected"}
          </Button>
          {meta.can_manage && (
            <>
              <Button variant="outline" size="sm" touch onClick={() => setAdding(true)}><UserPlus className="h-4 w-4" aria-hidden /> Add candidate</Button>
              <Button variant="outline" size="sm" touch onClick={onEdit}><Pencil className="h-4 w-4" aria-hidden /> Edit posting</Button>
            </>
          )}
        </div>
      </div>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !apps ? (
        <Loading label="Loading pipeline…" />
      ) : (
        <div className="overflow-x-auto pb-2" role="region" aria-label={`${posting.title} pipeline`} tabIndex={0}>
          <ol className="flex min-w-max gap-3">
            {columns.map((stage) => {
              const inStage = apps.filter((a) => a.stage === stage.key);
              return (
                <li key={stage.key} className="flex w-64 shrink-0 flex-col rounded-lg border border-border bg-secondary/20">
                  <h3 className="flex items-center justify-between border-b border-border px-3 py-2 text-sm font-medium">
                    <span>{stage.label}</span>
                    <Pill tone="neutral">{inStage.length}</Pill>
                  </h3>
                  <ul className="flex-1 space-y-2 p-2" aria-label={`${stage.label} candidates`}>
                    {inStage.length === 0 && <li className="px-1 py-3 text-center text-xs text-muted-foreground">No candidates</li>}
                    {inStage.map((a) => (
                      <li key={a.id} className="rounded-md border border-border bg-card p-2 shadow-sm">
                        <button type="button" onClick={() => onOpen(a.id)} className="w-full text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <span className="block truncate text-sm font-medium">{a.candidate_name}</span>
                          <span className="block truncate text-xs text-muted-foreground">{a.candidate_email}</span>
                          <span className="mt-1 flex flex-wrap gap-1">
                            {a.cv_attachment_id && <Pill tone="info">CV</Pill>}
                            {a.ai_summary && <Pill tone="violet">AI draft</Pill>}
                            {a.status === "rejected" && a.rejection_reason && <Pill tone="danger">{a.rejection_reason.replace(/_/g, " ")}</Pill>}
                          </span>
                        </button>
                        {meta.can_manage && a.status !== "hired" && (
                          <label className="mt-2 block text-xs text-muted-foreground">
                            <span className="sr-only">Move {a.candidate_name} to stage</span>
                            <Select value={a.stage} disabled={busy === a.id} onChange={(e) => void move(a, e.target.value)} className="h-8 text-xs">
                              {posting.stages.map((s) => (
                                <option key={s.key} value={s.key}>{s.key === HIRED_STAGE ? `${s.label} (via offer)` : s.label}</option>
                              ))}
                            </Select>
                          </label>
                        )}
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {adding && (
        <AddCandidateDialog
          posting={posting}
          onClose={() => setAdding(false)}
          onAdded={(id) => {
            setAdding(false);
            void load();
            onChanged();
            onOpen(id);
          }}
        />
      )}
    </div>
  );
}

/* ───────────────────────────── Candidate search ───────────────────────────── */

function CandidateSearch({ onOpen }: { onOpen: (postingId: string, applicationId: string) => void }) {
  const [q, setQ] = useState("");
  const debounced = useDebouncedValue(q, 300);
  const [rows, setRows] = useState<CandidateDTO[] | null>(null);
  const [apps, setApps] = useState<Record<string, ApplicationDTO[]>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api<{ candidates: CandidateDTO[] }>(`/api/recruiting/candidates${debounced ? `?q=${encodeURIComponent(debounced)}` : ""}`)
      .then((r) => !cancelled && setRows(r.candidates))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "Search failed"));
    return () => {
      cancelled = true;
    };
  }, [debounced]);

  async function expand(c: CandidateDTO) {
    if (apps[c.id]) return;
    try {
      const r = await api<{ applications: ApplicationDTO[] }>(`/api/recruiting/applications?candidate_id=${encodeURIComponent(c.id)}`);
      setApps((m) => ({ ...m, [c.id]: r.applications }));
    } catch {
      setApps((m) => ({ ...m, [c.id]: [] }));
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-border bg-card p-4">
      <h2 className="text-base font-semibold">Candidates</h2>
      <p className="text-sm text-muted-foreground">Pick a posting to see its pipeline, or search every candidate.</p>
      <SearchField value={q} onChange={setQ} placeholder="Search by name or email" label="Search candidates" />
      {error ? (
        <ErrorState message={error} />
      ) : !rows ? (
        <Loading label="Searching…" />
      ) : rows.length === 0 ? (
        <Empty title="No candidates" text={q ? "Nobody matches that search." : "Applications from your careers page appear here."} />
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((c) => (
            <li key={c.id} className="py-2">
              <details onToggle={(e) => (e.currentTarget.open ? void expand(c) : undefined)}>
                <summary className="cursor-pointer list-none rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <span className="font-medium">{c.full_name}</span> <span className="text-sm text-muted-foreground">{c.email}</span>
                  {c.hired_at && <Pill tone="success" className="ms-2">Hired</Pill>}
                </summary>
                <ul className="mt-2 space-y-1 ps-4">
                  {(apps[c.id] ?? []).map((a) => (
                    <li key={a.id}>
                      <button type="button" className="text-sm text-primary underline-offset-2 hover:underline" onClick={() => onOpen(a.posting_id, a.id)}>
                        {a.posting_title ?? "Job"} — {a.stage}
                      </button>
                    </li>
                  ))}
                  {apps[c.id] && apps[c.id].length === 0 && <li className="text-xs text-muted-foreground">No applications</li>}
                </ul>
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
