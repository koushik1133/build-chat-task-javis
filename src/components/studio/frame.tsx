"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Globe, Redo2, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Tabs, TabPanel, type TabDef } from "@/components/ui/tabs";
import { NotificationBell } from "@/components/notification-bell";
import { cn } from "@/lib/utils";
import { iconButtonCls } from "./fields";

/** The editor's shape: a header, the preview, and a side panel. On a phone the two take turns. */
export function StudioFrame<T extends string>({
  title,
  status,
  unsaved,
  history,
  toolbar,
  onSave,
  saving,
  onPublish,
  published,
  stale,
  banner,
  preview,
  tabs,
  tab,
  onTab,
  children,
}: {
  title: string;
  status: string;
  unsaved: boolean;
  history: { canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void };
  toolbar?: React.ReactNode;
  /** Left out when everything saves itself. */
  onSave?: () => void;
  saving?: boolean;
  onPublish?: () => void;
  published: boolean;
  /** The public site is behind what is on screen. */
  stale?: boolean;
  banner?: React.ReactNode;
  preview: React.ReactNode;
  tabs: ReadonlyArray<TabDef<T>>;
  tab: T;
  onTab: (t: T) => void;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const [view, setView] = useState<"preview" | "edit">("preview");

  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  async function back(e: React.MouseEvent) {
    if (!unsaved) return;
    e.preventDefault();
    if (await confirmDialog({ title: "Leave without saving?", body: "Your latest changes will be lost.", confirmLabel: "Leave", tone: "danger" })) router.push("/build");
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <Link href="/build" onClick={(e) => void back(e)} aria-label="Back to your sites" className={iconButtonCls}>
          <ArrowLeft className="h-4 w-4" aria-hidden />
        </Link>
        {/* On a phone the name gets a line of its own, with the buttons under it. */}
        <div className="me-auto min-w-0 flex-1 basis-[calc(100%-3.5rem)] sm:basis-0">
          <h1 className="truncate text-sm font-semibold">{title}</h1>
          <p className="truncate text-xs text-muted-foreground" role="status">
            {status}
          </p>
        </div>
        <button type="button" className={iconButtonCls} aria-label="Undo" title="Undo" disabled={!history.canUndo} onClick={history.undo}>
          <Undo2 className="h-4 w-4" aria-hidden />
        </button>
        <button type="button" className={iconButtonCls} aria-label="Redo" title="Redo" disabled={!history.canRedo} onClick={history.redo}>
          <Redo2 className="h-4 w-4" aria-hidden />
        </button>
        {toolbar}
        <span className="flex-1 sm:hidden" aria-hidden />
        {onSave && (
          <Button type="button" size="sm" variant="outline" touch disabled={!unsaved || saving} onClick={onSave}>
            {saving ? "Saving…" : "Save"}
          </Button>
        )}
        {onPublish && (
          <Button type="button" size="sm" touch onClick={onPublish}>
            <Globe className="h-3.5 w-3.5" aria-hidden /> {published ? (stale ? "Publish changes" : "Published") : "Publish"}
          </Button>
        )}
        <div className="hidden sm:block">
          <NotificationBell />
        </div>
      </header>

      {banner && <div className="border-b border-border px-3 pt-2">{banner}</div>}

      <div role="group" aria-label="Show" className="flex gap-1 border-b border-border p-1.5 lg:hidden">
        {(["preview", "edit"] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => setView(v)}
            className={cn("min-h-11 flex-1 rounded-md text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", view === v ? "bg-secondary" : "text-muted-foreground")}
          >
            {v === "preview" ? "Preview" : "Edit"}
          </button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1">
        <section aria-label="Preview" className={cn("min-w-0 flex-1 flex-col gap-2 bg-secondary/30 p-2 sm:p-3 lg:flex", view === "preview" ? "flex" : "hidden")}>
          {preview}
        </section>
        <aside aria-label="Editor" className={cn("w-full min-w-0 flex-col border-border bg-card lg:flex lg:w-[26rem] lg:shrink-0 lg:border-s", view === "edit" ? "flex" : "hidden")}>
          <Tabs id="studio" label="Editor panels" tabs={tabs} value={tab} onChange={onTab} className="m-2 shrink-0 gap-0.5 [&>button]:flex-auto [&>button]:justify-center [&>button]:px-2" />
          <TabPanel id="studio" value={tab} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4 pt-1">
            {children}
          </TabPanel>
        </aside>
      </div>
    </div>
  );
}
