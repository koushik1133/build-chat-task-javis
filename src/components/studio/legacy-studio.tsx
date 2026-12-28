"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Pencil, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Banner, Empty } from "@/components/ui/feedback";
import { injectEditScript } from "@/lib/inline-edit";
import { detectArtDirection } from "@/lib/studio/art-direction";
import type { BusinessData } from "@/lib/studio/data-types";
import { PREVIEW_SANDBOX_SCRIPTS, withStorageShim } from "@/lib/studio/safety";
import { getHistory, getSite, rebuildSite, refineSite, revertSite, saveHtml, type StudioSite } from "./api";
import { HistoryPanel, LeadsPanel, VisitsPanel, type Revision } from "./activity-panels";
import { AiExtras } from "./ai-extras";
import { ChatPanel, useChat } from "./chat-panel";
import { downloadHtml } from "./download";
import { StudioFrame } from "./frame";
import { DeviceToggle, type Device } from "./preview";
import { PublishDialog } from "./publish-dialog";

type Tab = "chat" | "history" | "code" | "activity";

const TABS = [
  { id: "chat", label: "Chat" },
  { id: "history", label: "History" },
  { id: "code", label: "Code" },
  { id: "activity", label: "Leads" },
] as const;

const SUGGESTIONS = ["Make it brighter", "Bigger headings", "More whitespace", "Shorten the text", "Add an FAQ section", "Add a testimonials section"];

const BASE_ID = "studio-preview-base";
const BASE = `<base id="${BASE_ID}" href="about:srcdoc">`;

/** Keep in-page links inside the frame; without this `#about` would load the app there. */
function withBase(html: string): string {
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${BASE}`) : BASE + html;
}

/**
 * A site made before the current builder: free-form HTML that may carry its own script. It runs only inside a sandbox
 * with no access to the signed-in session, and the one thing it may ask for is saving text the owner is editing.
 */
export function LegacyStudio({
  site,
  data,
  aiReady,
  canEdit,
  onSite,
}: {
  site: StudioSite;
  data: BusinessData;
  aiReady: boolean;
  canEdit: boolean;
  onSite: (site: StudioSite) => void;
}) {
  const [tab, setTab] = useState<Tab>("chat");
  const [device, setDevice] = useState<Device>("desktop");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [version, setVersion] = useState(0);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  /** The revision on screen, once undo or redo has moved; null means the newest. */
  const [at, setAt] = useState<number | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  // While editing, the frame keeps its own copy so saving does not reload it under the cursor.
  const [editSource, setEditSource] = useState("");
  const siteRef = useRef(site);
  siteRef.current = site;

  useEffect(() => {
    if (window.matchMedia("(max-width: 640px)").matches) setDevice("phone");
  }, []);

  useEffect(() => {
    getHistory(site.id)
      .then((r) => {
        setRevisions(r);
        setAt(null);
      })
      .catch(() => setRevisions([]));
  }, [site.id, version]);

  const reload = useCallback(async () => {
    const fresh = await getSite(siteRef.current.id);
    onSite(fresh);
    setVersion((v) => v + 1);
    setEditing(false);
  }, [onSite]);

  useEffect(() => {
    if (!editing) return;
    async function onMessage(e: MessageEvent) {
      // Only our own preview frame, and only the save message: scripts in an old page can post anything.
      if (e.source !== frame.current?.contentWindow) return;
      const message = e.data as { type?: unknown; html?: unknown } | null;
      if (message?.type !== "jarvis:save" || typeof message.html !== "string") return;
      const html = message.html.replace(BASE, "").replace(new RegExp(`<base id="${BASE_ID}"[^>]*>`, "g"), "");
      setStatus("Saving…");
      try {
        await saveHtml(siteRef.current.id, html);
        onSite({ ...siteRef.current, html, updatedAt: new Date().toISOString() });
        setVersion((v) => v + 1);
        setStatus("Saved");
        setError("");
      } catch (err) {
        setStatus("Not saved");
        setError((err as Error).message);
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [editing, onSite]);

  const chat = useChat(async (instruction) => {
    const result = await refineSite(site.id, instruction);
    if (!result.changed) return result.notice ?? "Nothing changed. Try saying it another way.";
    await reload();
    return result.notice ?? "Done. Use Undo if you liked it better before.";
  });

  async function restore(revisionId: string) {
    setError("");
    setBusy(true);
    try {
      await revertSite(site.id, revisionId);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function move(by: -1 | 1) {
    const current = at ?? revisions.length - 1;
    const next = current + by;
    if (next < 0 || next >= revisions.length) return;
    setError("");
    setBusy(true);
    try {
      await revertSite(site.id, revisions[next].id);
      onSite(await getSite(site.id));
      setAt(next);
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function rebuild() {
    const ok = await confirmDialog({
      title: "Rebuild with the new builder?",
      body: "A new design is made from your business details. Your current site stays in History, and the public link does not change until you publish.",
      confirmLabel: "Rebuild",
    });
    if (!ok) return;
    setBusy(true);
    setError("");
    try {
      await rebuildSite(site.id, detectArtDirection(data));
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const preview = useMemo(() => withBase(withStorageShim(site.html)), [site.html]);
  const position = at ?? revisions.length - 1;
  const published = Boolean(site.publishedSlug);
  const stale = Boolean(site.publishedAt && site.updatedAt && Date.parse(site.updatedAt) > Date.parse(site.publishedAt) + 1000);

  return (
    <>
      <StudioFrame
        title={site.title}
        status={!canEdit ? "View only" : busy ? "Working…" : status || (published ? (stale ? "Publish to update the public site." : "Published and up to date") : "Made with the earlier builder")}
        unsaved={false}
        onPublish={canEdit ? () => setPublishing(true) : undefined}
        published={published}
        stale={stale}
        history={{
          canUndo: canEdit && !busy && !chat.busy && position > 0,
          canRedo: canEdit && !busy && !chat.busy && at !== null && position < revisions.length - 1,
          undo: () => void move(-1),
          redo: () => void move(1),
        }}
        toolbar={
          <>
            {canEdit && (
              <Button
                type="button"
                size="sm"
                touch
                variant={editing ? "default" : "outline"}
                aria-pressed={editing}
                onClick={() => {
                  if (!editing) setEditSource(withBase(injectEditScript(site.html)));
                  setEditing((v) => !v);
                  setStatus("");
                }}
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden /> {editing ? "Done" : "Edit text"}
              </Button>
            )}
            <DeviceToggle value={device} onChange={setDevice} />
          </>
        }
        banner={
          <>
            {error && (
              <Banner tone="error" className="mb-2" onDismiss={() => setError("")}>
                {error}
              </Banner>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 text-xs text-muted-foreground">
              <p>This site was made with the earlier builder. It still works here; rebuilding adds sections, styles and instant editing.</p>
              {canEdit && (
                <Button type="button" size="sm" variant="outline" touch disabled={busy || chat.busy} onClick={() => void rebuild()}>
                  <Wand2 className="h-3.5 w-3.5" aria-hidden /> Rebuild
                </Button>
              )}
            </div>
          </>
        }
        preview={
          <>
            {editing && <p className="text-xs text-muted-foreground">Click any text to change it. It saves when you click away.</p>}
            <div className="flex min-h-0 flex-1 justify-center">
              <iframe
                key={editing ? "edit" : "view"}
                ref={frame}
                title={`Preview of ${site.title}`}
                sandbox={PREVIEW_SANDBOX_SCRIPTS}
                srcDoc={editing ? editSource : preview}
                className="h-full rounded-lg border border-border bg-white shadow-sm"
                style={{ width: device === "phone" ? 390 : "100%", maxWidth: "100%" }}
              />
            </div>
          </>
        }
        tabs={TABS}
        tab={tab}
        onTab={(t) => setTab(t)}
      >
        {!canEdit && (tab === "chat" || tab === "history") ? (
          <Empty title="View only" text="Ask a workspace owner for edit access to change this site." />
        ) : tab === "chat" ? (
          <ChatPanel
            chat={chat}
            disabled={busy || !aiReady}
            suggestions={aiReady ? SUGGESTIONS : []}
            intro="Describe a change to this site."
            notice={aiReady ? undefined : "Changing this older site by chat needs an AI key, which is not set up. Rebuild it to make changes without AI, or use Edit text."}
          >
            {aiReady && <AiExtras legacy siteId={site.id} busy={busy || chat.busy} onApply={(text) => void chat.send(text)} />}
          </ChatPanel>
        ) : tab === "history" ? (
          <HistoryPanel siteId={site.id} version={version} busy={busy || chat.busy} unsaved={false} onRestore={restore} />
        ) : tab === "code" ? (
          <CodeView html={site.html} />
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
          title={site.title}
          publishedSlug={site.publishedSlug}
          stale={stale}
          prepare={async () => true}
          onPublished={(slug) => onSite({ ...siteRef.current, publishedSlug: slug, publishedAt: slug ? new Date().toISOString() : null, updatedAt: slug ? new Date().toISOString() : siteRef.current.updatedAt })}
          onDownload={() => downloadHtml(site.title, site.html)}
          onClose={() => setPublishing(false)}
        />
      )}
    </>
  );
}

function CodeView({ html }: { html: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2">
      <Button
        type="button"
        size="sm"
        variant="outline"
        touch
        onClick={() =>
          void navigator.clipboard.writeText(html).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
        }
      >
        {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
        {copied ? "Copied" : "Copy code"}
      </Button>
      <pre tabIndex={0} aria-label="Page source" className="max-h-[70vh] overflow-auto rounded-lg border border-border bg-background p-3 text-[11px] leading-relaxed">
        <code>{html}</code>
      </pre>
    </div>
  );
}
