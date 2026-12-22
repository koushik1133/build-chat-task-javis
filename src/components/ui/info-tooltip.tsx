"use client";

import { HelpCircle } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const WIDTH = 256;
const GAP = 8;

/**
 * Help text on hover, focus or tap. Drawn on the body and kept inside the
 * screen, so a page that clips its content cannot cut it off.
 */
export function InfoTooltip({ text, children }: { text: string; children?: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null);
  const id = useId();
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const left = Math.min(Math.max(GAP, r.left + r.width / 2 - WIDTH / 2), Math.max(GAP, window.innerWidth - WIDTH - GAP));
    setPos({ left, top: r.bottom + GAP });
  };
  const hide = () => setPos(null);

  useEffect(() => {
    if (!pos) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [pos]);

  return (
    <span className="inline-flex items-center gap-1.5">
      {children}
      {/* A span, not a button: some callers sit inside a button. */}
      <span
        ref={ref}
        role="button"
        tabIndex={0}
        aria-label="More information"
        aria-describedby={pos ? id : undefined}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={hide}
        onClick={(e) => {
          e.stopPropagation();
          show();
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          show();
        }}
        className="relative inline-flex cursor-help rounded-full after:absolute after:-inset-2.5 after:content-[''] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <HelpCircle className="h-4 w-4" aria-hidden />
      </span>
      {pos &&
        createPortal(
          <span
            id={id}
            role="tooltip"
            style={{ left: pos.left, top: pos.top, width: WIDTH }}
            className="pointer-events-none fixed z-[70] rounded-lg border border-border bg-popover px-3 py-2 text-sm font-normal text-popover-foreground shadow-lg"
          >
            {text}
          </span>,
          document.body
        )}
    </span>
  );
}
