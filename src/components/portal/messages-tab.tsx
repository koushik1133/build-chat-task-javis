"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, MessageSquare, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Banner, SkeletonList } from "@/components/ui/feedback";
import { useT, useTn } from "@/components/i18n/provider";
import { PORTAL_MESSAGE_MAX } from "@/lib/portal-rules";
import { cn } from "@/lib/utils";
import { Section, useApiErrorText, usePortalFormat } from "./portal-ui";


interface Msg {
  id: string;
  direction: "in" | "out";
  body: string;
  created_at: string;
}

const POLL_MS = 15_000;

class SendError extends Error {}

/** Message thread with the team. Polls every 15s while the page is visible; staff replies are marked read on open. */
export function MessagesTab({ token, onRead }: { token: string; onRead: () => void }) {
  const t = useT();
  const tn = useTn();
  const f = usePortalFormat();
  const apiError = useApiErrorText();
  const [msgs, setMsgs] = useState<Msg[] | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cursor = useRef<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const [announce, setAnnounce] = useState("");

  const merge = useCallback((incoming: Msg[]) => {
    if (incoming.length === 0) return;
    setMsgs((prev) => {
      const seen = new Set((prev ?? []).map((m) => m.id));
      const next = [...(prev ?? []), ...incoming.filter((m) => !seen.has(m.id))];
      cursor.current = next[next.length - 1]?.created_at ?? cursor.current;
      return next;
    });
  }, []);

  const poll = useCallback(
    async (initial = false) => {
      try {
        const qs = new URLSearchParams({ markRead: "1" });
        if (cursor.current) qs.set("since", cursor.current);
        const r = await fetch(`/api/p/portal/${token}/messages?${qs}`);
        if (!r.ok) throw new Error("load_failed");
        const d = (await r.json()) as { messages: Msg[] };
        if (initial) {
          setMsgs(d.messages);
          cursor.current = d.messages[d.messages.length - 1]?.created_at ?? null;
          onRead();
        } else {
          merge(d.messages);
          const fromTeam = d.messages.filter((m) => m.direction === "out").length;
          if (fromTeam > 0) setAnnounce(tn("public.portal.messages.newFromTeam", fromTeam));
        }
        setError(null);
      } catch {
        if (initial) setMsgs([]);
        setError(t("public.portal.messages.loadFailed"));
      }
    },
    [token, merge, onRead, t, tn]
  );

  useEffect(() => {
    void poll(true);
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, POLL_MS);
    // Catch up straight away when the tab becomes visible again.
    const onVis = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [poll]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [msgs?.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/p/portal/${token}/messages`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ body: text }) });
      if (r.status === 429) throw new SendError(t("public.portal.messages.tooFast"));
      if (r.status === 413) throw new SendError(t("public.portal.messages.tooLong", { max: f.number(PORTAL_MESSAGE_MAX) }));
      if (!r.ok) throw new SendError(apiError(r.status, await r.json().catch(() => ({})), t("public.portal.messages.sendFailed")));
      merge([((await r.json()) as { message: Msg }).message]);
      setText("");
    } catch (e2) {
      setError(e2 instanceof SendError ? e2.message : t("public.portal.messages.sendFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section icon={MessageSquare} title={t("public.portal.messages.title")} id="msg-h">
      <p className="sr-only" role="status" aria-live="polite">{announce}</p>
      {error && <Banner tone="error">{error}</Banner>}
      {!msgs ? (
        <SkeletonList count={3} itemClassName="h-12" label={t("public.portal.messages.loading")} />
      ) : (
        <div className="max-h-[50dvh] min-h-24 space-y-2 overflow-y-auto pe-1" role="log" aria-live="polite" aria-label={t("public.portal.messages.conversation")} tabIndex={0}>
          {msgs.length === 0 && <p className="py-4 text-center text-sm text-muted-foreground">{t("public.portal.messages.empty")}</p>}
          {msgs.map((m) => (
            <div key={m.id} className={cn("max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm [overflow-wrap:anywhere]", m.direction === "in" ? "ms-auto bg-primary text-primary-foreground" : "border border-border bg-secondary/40")}>
              <bdi>{m.body}</bdi>
              <div className="mt-1 text-[11px] opacity-80">
                <span className="sr-only">{t(m.direction === "in" ? "public.portal.messages.fromYou" : "public.portal.messages.fromTeam")}</span>
                {f.whenIn(m.created_at)}
              </div>
            </div>
          ))}
          <div ref={endRef} />
        </div>
      )}
      <form onSubmit={send} className="mt-3 flex items-end gap-2">
        <div className="flex-1">
          <label htmlFor="portal-msg" className="sr-only">{t("public.portal.messages.yourMessage")}</label>
          <Textarea id="portal-msg" rows={2} dir="auto" value={text} maxLength={PORTAL_MESSAGE_MAX} onChange={(e) => setText(e.target.value)} placeholder={t("public.portal.messages.placeholder")} />
          <p className="mt-1 text-end text-[11px] tabular-nums text-muted-foreground">{t("public.portal.messages.charCount", { count: f.number(text.length), max: f.number(PORTAL_MESSAGE_MAX) })}</p>
        </div>
        <Button type="submit" touch disabled={busy || !text.trim()} aria-label={t("public.portal.messages.send")} className="mb-6">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Send className="h-4 w-4 rtl:-scale-x-100" aria-hidden />}
        </Button>
      </form>
    </Section>
  );
}
