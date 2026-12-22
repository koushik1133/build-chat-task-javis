"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Textarea } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface ChatTurn {
  id: number;
  from: "you" | "studio";
  text: string;
  failed?: boolean;
}

/** The conversation is kept by the screen that owns it, so switching tabs does not lose it. */
export function useChat(apply: (instruction: string) => Promise<string>) {
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState("");
  const next = useRef(0);
  const add = (from: ChatTurn["from"], text: string, failed = false) => setTurns((t) => [...t, { id: ++next.current, from, text, failed }]);

  async function send(text: string) {
    const instruction = text.trim();
    if (!instruction || busy) return;
    setBusy(true);
    setDraft("");
    add("you", instruction);
    try {
      add("studio", await apply(instruction));
    } catch (e) {
      add("studio", (e as Error).message, true);
      // Give the words back so they can be sent again.
      setDraft((current) => current || instruction);
    } finally {
      setBusy(false);
    }
  }

  return { turns, busy, draft, setDraft, send };
}

export function ChatPanel({
  chat,
  aiReady,
  disabled,
  suggestions,
  intro,
  children,
}: {
  chat: ReturnType<typeof useChat>;
  aiReady: boolean;
  disabled: boolean;
  suggestions: string[];
  intro: string;
  children?: React.ReactNode;
}) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [chat.turns.length, chat.busy]);
  const off = !aiReady || disabled;

  return (
    <div className="flex min-h-full flex-col gap-3">
      {!aiReady ? (
        <Banner tone="info" className="mb-0">
          Changing the site by chat needs an AI key, which is not set up. Everything can still be edited under Sections, Design and Details.
        </Banner>
      ) : (
        <p className="text-xs text-muted-foreground">{intro}</p>
      )}

      <div role="log" aria-live="polite" aria-label="Changes you asked for" className="flex-1 space-y-2">
        {chat.turns.map((t) => (
          <p
            key={t.id}
            className={cn(
              "w-fit max-w-[90%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm [overflow-wrap:anywhere]",
              t.from === "you" ? "ms-auto bg-primary text-primary-foreground" : t.failed ? "border border-destructive/40 bg-destructive/10 text-destructive" : "bg-secondary",
            )}
          >
            <span className="sr-only">{t.from === "you" ? "You: " : "AI Studio: "}</span>
            {t.text}
          </p>
        ))}
        {chat.busy && (
          <p className="flex w-fit items-center gap-2 rounded-lg bg-secondary px-3 py-2 text-sm">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Working on it…
          </p>
        )}
        <div ref={end} />
      </div>

      {aiReady && (
        <ul className="flex flex-wrap gap-1.5">
          {suggestions.map((s) => (
            <li key={s}>
              <button
                type="button"
                disabled={off || chat.busy}
                onClick={() => void chat.send(s)}
                className="min-h-11 rounded-full border border-border px-3 py-1.5 text-xs hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-8"
              >
                {s}
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void chat.send(chat.draft);
        }}
      >
        <label htmlFor="studio-chat" className="sr-only">
          Describe a change
        </label>
        <Textarea
          id="studio-chat"
          rows={2}
          maxLength={800}
          value={chat.draft}
          disabled={off}
          placeholder={aiReady ? "Describe a change" : "Needs an AI key"}
          className="resize-none"
          onChange={(e) => chat.setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void chat.send(chat.draft);
            }
          }}
        />
        <Button type="submit" size="icon" touch aria-label="Send" disabled={off || chat.busy || !chat.draft.trim()}>
          <Send className="h-4 w-4" aria-hidden />
        </Button>
      </form>
      {aiReady && children}
    </div>
  );
}
