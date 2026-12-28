"use client";

import { useEffect, useRef, useState } from "react";
import { HelpCircle, Lightbulb, Map } from "lucide-react";
import { OPEN_FEATURE_REQUEST_EVENT, OPEN_TOUR_EVENT } from "@/components/shell-events";

/** Top-bar help: the product tour and feature requests, instead of two floating buttons. */
export function HelpMenu() {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  function fire(name: string) {
    setOpen(false);
    // Focus the trigger first so the dialog returns focus here when it closes.
    buttonRef.current?.focus();
    window.dispatchEvent(new Event(name));
  }

  const item =
    "flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-start text-sm hover:bg-secondary focus-visible:bg-secondary focus-visible:outline-none";
  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-label="Help"
        title="Help"
        aria-expanded={open}
        aria-controls="help-menu"
        onClick={() => setOpen((v) => !v)}
        className="flex h-10 w-10 sm:h-9 sm:w-9 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <HelpCircle className="h-4 w-4" aria-hidden />
      </button>
      {open && (
        <div id="help-menu" className="absolute end-0 top-full z-50 mt-2 w-56 rounded-xl border border-border bg-card p-1 shadow-2xl">
          <button type="button" className={item} onClick={() => fire(OPEN_TOUR_EVENT)}>
            <Map className="h-4 w-4 text-muted-foreground" aria-hidden /> Take the tour
          </button>
          <button type="button" className={item} onClick={() => fire(OPEN_FEATURE_REQUEST_EVENT)}>
            <Lightbulb className="h-4 w-4 text-muted-foreground" aria-hidden /> Request a feature
          </button>
        </div>
      )}
    </div>
  );
}
