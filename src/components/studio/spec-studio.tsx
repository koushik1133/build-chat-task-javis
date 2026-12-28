"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Banner, Empty } from "@/components/ui/feedback";
import { useDebouncedValue } from "@/components/ui/hooks";
import type { BusinessData } from "@/lib/studio/data-types";
import { isVisible, renderSite } from "@/lib/studio/render";
import type { SiteSpec } from "@/lib/studio/spec";
import { getSite, refineSite, revertSite, saveSpec, type StudioSite } from "./api";
import { HistoryPanel, LeadsPanel, VisitsPanel } from "./activity-panels";
import { AiExtras } from "./ai-extras";
import { ChatPanel, useChat } from "./chat-panel";
import { DesignPanel } from "./design-panel";
import { DetailsPanel } from "./details-panel";
import { downloadHtml } from "./download";
import { StudioFrame } from "./frame";
import { noticeKey } from "./notice";
import { push, redo, startHistory, undo, type History } from "./history";
import { DeviceToggle, Preview, type Device } from "./preview";
import { PublishDialog } from "./publish-dialog";
import { SectionPanel } from "./section-list";
import { cleanSpec, findSection, specProblems, type Problem } from "./spec-edit";

type Tab = "chat" | "sections" | "design" | "details" | "history" | "activity";

const TABS = [
  { id: "chat", label: "Chat" },
  { id: "sections", label: "Sections" },
  { id: "design", label: "Design" },
  { id: "details", label: "Details" },
  { id: "history", label: "History" },
  { id: "activity", label: "Leads" },
] as const;

const SUGGESTIONS = ["Make the wording warmer", "Shorten the text", "Add an FAQ section", "Write a stronger headline"];
/** Changes that are done by rule, so they work with no AI key. */
const PLAIN_SUGGESTIONS = ["Make it darker", "Add an FAQ section", "Add opening hours", "Change the colour to green"];

const fingerprint = (spec: SiteSpec) => JSON.stringify(cleanSpec(spec));

export function SpecStudio({
  site,
  spec,
  data,
  aiReady,
  canEdit,
  onSite,
}: {
  site: StudioSite;
  spec: SiteSpec;
  data: BusinessData;
  aiReady: boolean;
  canEdit: boolean;
  /** Tell the parent the stored site changed, so it can switch editors if the version restored has no spec. */
  onSite: (site: StudioSite) => void;
}) {
  const [history, setHistory] = useState<History<SiteSpec>>(() => startHistory(spec));
  const draft = history.present;
  const [saved, setSaved] = useState(() => fingerprint(spec));
  const [version, setVersion] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [problems, setProblems] = useState<Problem[]>([]);
  const [tab, setTab] = useState<Tab>("sections");
  const [selected, setSelected] = useState<string | null>(null);
  const [pageId, setPageId] = useState(spec.pages[0].id);
  const [onlySection, setOnlySection] = useState(true);
  const [device, setDevice] = useState<Device>("desktop");
  const [publishing, setPublishing] = useState(false);
  const [origin, setOrigin] = useState("");
  const [welcome, setWelcome] = useState("");
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => setOrigin(window.location.origin), []);
  // How the first version was written, when the start screen was told something worth passing on.
  useEffect(() => setWelcome(sessionStorage.getItem(noticeKey(site.id)) ?? ""), [site.id]);
  useEffect(() => {
    // Phones start on the phone preview: it is what fits.
    if (window.matchMedia("(max-width: 640px)").matches) setDevice("phone");
  }, []);

  const unsaved = useMemo(() => fingerprint(draft) !== saved, [draft, saved]);
  const page = draft.pages.find((p) => p.id === pageId) ?? draft.pages[0];
  const hit = tab === "sections" && selected ? findSection(draft, selected) : null;

  const change = (next: SiteSpec, field = "") => {
    setHistory((h) => push(h, next, field));
    setError("");
    setProblems((p) => (p.length ? specProblems(next) : p));
  };

  const debounced = useDebouncedValue(draft, 150);
  const lastHtml = useRef("");
  const html = useMemo(() => {
    if (!origin) return "";
    const clean = cleanSpec(debounced);
    const focus = hit && onlySection ? findSection(clean, hit.section.id) : null;
    const first = clean.pages.find((p) => p.id === pageId) ?? clean.pages[0];
    const view: SiteSpec = focus
      ? { ...clean, nav: {}, pages: [{ ...focus.page, sections: [{ ...focus.section, hidden: false }] }] }
      : { ...clean, pages: [first, ...clean.pages.filter((p) => p !== first)] };
    try {
      lastHtml.current = renderSite(view, data, { appOrigin: origin, siteId: site.id, mode: "preview" });
    } catch (e) {
      // Half-typed values must not blank the preview; the last good page stays.
      console.warn("[studio] preview not updated:", e);
    }
    return lastHtml.current;
  }, [debounced, data, origin, site.id, pageId, onlySection, hit?.section.id]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Store the draft. False when it cannot be saved. */
  async function save(): Promise<boolean> {
    const current = draftRef.current;
    if (fingerprint(current) === saved) return true;
    const found = specProblems(current);
    setProblems(found);
    if (found.length) {
      const where = found[0].where;
      if (findSection(current, where)) {
        setTab("sections");
        setSelected(where);
      } else setTab(where === "brand" ? "design" : "details");
      return false;
    }
    setSaving(true);
    setError("");
    try {
      const clean = cleanSpec(current);
      await saveSpec(site.id, clean);
      setSaved(JSON.stringify(clean));
      setVersion((v) => v + 1);
      onSite({ ...site, spec: clean, title: site.title, updatedAt: new Date().toISOString() });
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  }

  /** Take what the server now holds, keeping the old draft one undo away. */
  async function reload() {
    const fresh = await getSite(site.id);
    onSite(fresh);
    setVersion((v) => v + 1);
    if (!fresh.spec) return;
    const next = fresh.spec;
    setHistory((h) => push(h, next));
    setSaved(fingerprint(next));
    setProblems([]);
    setSelected((s) => (s && findSection(next, s) ? s : null));
  }

  const chat = useChat(async (instruction) => {
    if (!(await save())) throw new Error("Fix the problems shown in the editor first, then ask again.");
    const result = await refineSite(site.id, instruction);
    if (!result.changed) return result.notice ?? "Nothing changed. Try saying it another way.";
    await reload();
    return result.notice ?? "Done. Undo if you liked it better before.";
  });

  async function restore(revisionId: string) {
    setError("");
    try {
      await revertSite(site.id, revisionId);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const step = (fn: typeof undo) => {
    setHistory((h) => fn(h));
    setProblems([]);
  };

  const keys = useRef({ save, step });
  keys.current = { save, step };
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        void keys.current.save();
        return;
      }
      // Text fields keep their own undo.
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable=true]")) return;
      if (key === "z") {
        e.preventDefault();
        keys.current.step(e.shiftKey ? redo : undo);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const published = Boolean(site.publishedSlug);
  const stale = unsaved || Boolean(site.publishedAt && site.updatedAt && Date.parse(site.updatedAt) > Date.parse(site.publishedAt) + 1000);
  const status = saving ? "Saving…" : unsaved ? "Unsaved changes" : published ? (stale ? "Saved. Publish to update the public site." : "Published and up to date") : "Saved. Not published yet.";
  const hiddenFocus = hit && onlySection ? (hit.section.hidden ? "This section is hidden, so visitors do not see it." : !isVisible(draft, data, hit.section) ? "This section has nothing to show yet, so it is left off the site." : "") : "";

  return (
    <>
      <StudioFrame
        title={draft.meta.name || site.title}
        status={canEdit ? status : "View only"}
        unsaved={unsaved}
        saving={saving}
        onSave={canEdit ? () => void save() : undefined}
        onPublish={canEdit ? () => setPublishing(true) : undefined}
        published={published}
        stale={stale}
        history={{ canUndo: canEdit && history.past.length > 0, canRedo: canEdit && history.future.length > 0, undo: () => step(undo), redo: () => step(redo) }}
        toolbar={<DeviceToggle value={device} onChange={setDevice} />}
        banner={
          error || problems.length > 0 ? (
            <Banner tone="error" className="mb-2" onDismiss={() => { setError(""); setProblems([]); }}>
              {error || (
                <>
                  Not saved yet:
                  <ul className="list-disc ps-4">
                    {[...new Set(problems.map((p) => p.message))].map((m) => (
                      <li key={m}>{m}</li>
                    ))}
                  </ul>
                </>
              )}
            </Banner>
          ) : welcome ? (
            <Banner tone="info" className="mb-2" onDismiss={() => { sessionStorage.removeItem(noticeKey(site.id)); setWelcome(""); }}>
              {welcome}
            </Banner>
          ) : null
        }
        preview={
          <>
            {hit && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-muted-foreground" role="status">
                  {hiddenFocus}
                </span>
                <button type="button" className="min-h-11 underline underline-offset-2 sm:min-h-0" onClick={() => setOnlySection((v) => !v)}>
                  {onlySection ? "Show the whole page" : "Show only this section"}
                </button>
              </div>
            )}
            <div className="min-h-0 flex-1">
              <Preview html={html} device={device} title={`Preview of ${draft.meta.name}`} />
            </div>
          </>
        }
        tabs={TABS}
        tab={tab}
        onTab={(t) => setTab(t)}
      >
        {!canEdit && tab !== "activity" ? (
          <Empty title="View only" text="Ask a workspace owner for edit access to change this site." />
        ) : tab === "chat" ? (
          <ChatPanel
            chat={chat}
            disabled={saving}
            suggestions={aiReady ? SUGGESTIONS : PLAIN_SUGGESTIONS}
            intro="Say what to change in the wording, sections or look. Your prices, reviews and contact details are never rewritten."
            notice={aiReady ? undefined : "No AI key is set up. Simple changes still work here, such as darker or lighter, colours, fonts, adding, hiding or moving sections, and the headline. For wording, edit under Sections."}
          >
            <AiExtras siteId={site.id} busy={saving || chat.busy} onApply={(text) => void chat.send(text)} />
          </ChatPanel>
        ) : tab === "sections" ? (
          <SectionPanel spec={draft} data={data} pageId={page.id} selected={selected} problems={problems} onPage={(id) => { setPageId(id); setSelected(null); }} onSelect={setSelected} onChange={change} />
        ) : tab === "design" ? (
          <DesignPanel spec={draft} data={data} onChange={change} />
        ) : tab === "details" ? (
          <DetailsPanel spec={draft} data={data} onChange={change} />
        ) : tab === "history" ? (
          <HistoryPanel siteId={site.id} version={version} busy={saving || chat.busy} unsaved={unsaved} onRestore={restore} />
        ) : (
          <div className="space-y-6">
            <LeadsPanel siteId={site.id} />
            <VisitsPanel siteId={site.id} />
          </div>
        )}
      </StudioFrame>
      {publishing && (
        <PublishDialog
          siteId={site.id}
          title={draft.meta.name}
          publishedSlug={site.publishedSlug}
          stale={stale}
          prepare={save}
          onPublished={(slug) => onSite({ ...site, spec: cleanSpec(draftRef.current), publishedSlug: slug, publishedAt: slug ? new Date().toISOString() : null, updatedAt: slug ? new Date().toISOString() : site.updatedAt })}
          onDownload={() => downloadHtml(draft.meta.name, renderSite(cleanSpec(draft), data, { appOrigin: origin, siteId: site.id, mode: "export" }))}
          onClose={() => setPublishing(false)}
        />
      )}
    </>
  );
}
