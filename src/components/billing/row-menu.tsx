"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MoreHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface RowAction {
  label: string;
  icon?: React.ReactNode;
  onSelect?: () => void;
  /** Makes the item a link that opens in a new tab (PDF downloads). */
  href?: string;
  disabled?: boolean;
  danger?: boolean;
}

const WIDTH = 232;
const ITEM = "flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-start text-sm hover:bg-secondary focus:bg-secondary focus-visible:outline-none disabled:opacity-50 sm:min-h-9 [&_svg]:h-4 [&_svg]:w-4 [&_svg]:shrink-0";

/**
 * The "More" button of a list row: everything that is not the row's next step. Arrow keys, Home and End move between
 * items, Escape and an outside click close it, and focus goes back to the button. Drawn on the body so no card clips it.
 */
export function RowMenu({ label, actions }: { label: string; actions: Array<RowAction | false | null | undefined> }) {
  const items = actions.filter((a): a is RowAction => Boolean(a));
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const enabled = () => Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? []);
  function close(refocus: boolean) {
    setOpen(false);
    setPlace(null);
    if (refocus) trigger.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    if (!open || !trigger.current || !menu.current) return;
    const r = trigger.current.getBoundingClientRect();
    const height = menu.current.scrollHeight;
    // Phones and tablets have a tab bar along the bottom that would cover the last items.
    const below = window.innerHeight - r.bottom - (window.innerWidth < 1024 ? 80 : 8);
    const above = r.top - 8;
    const up = height > below && above > below;
    const maxHeight = Math.max(120, up ? above : below);
    const rtl = getComputedStyle(trigger.current).direction === "rtl";
    const left = Math.min(Math.max(8, rtl ? r.left : r.right - WIDTH), window.innerWidth - WIDTH - 8);
    setPlace({ left, maxHeight, top: up ? r.top - Math.min(height, maxHeight) - 4 : r.bottom + 4 });
  }, [open]);

  useEffect(() => {
    if (!place) return;
    enabled()[0]?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !trigger.current?.contains(t)) close(false);
    };
    const resize = () => close(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", resize);
    };
  }, [place]);

  function onKeyDown(e: React.KeyboardEvent) {
    const list = enabled();
    const at = list.indexOf(document.activeElement as HTMLElement);
    const move = (n: number) => {
      e.preventDefault();
      list[(n + list.length) % list.length]?.focus();
    };
    if (e.key === "ArrowDown") move(at + 1);
    else if (e.key === "ArrowUp") move(at - 1);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(list.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Tab") close(true);
  }

  if (items.length === 0) return null;
  return (
    <>
      <Button
        ref={trigger}
        type="button"
        size="sm"
        variant="ghost"
        touch
        className="max-sm:min-w-11"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <MoreHorizontal className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">More</span>
      </Button>
      {open &&
        createPortal(
          <div
            ref={menu}
            id={id}
            role="menu"
            aria-label={label}
            onKeyDown={onKeyDown}
            style={{ width: WIDTH, left: place?.left ?? 0, top: place?.top ?? 0, maxHeight: place?.maxHeight, visibility: place ? "visible" : "hidden" }}
            className="fixed z-50 overflow-y-auto rounded-lg border border-border bg-card p-1 text-card-foreground shadow-lg"
          >
            {items.map((a) =>
              a.href ? (
                <a key={a.label} role="menuitem" tabIndex={-1} href={a.href} target="_blank" rel="noopener" className={ITEM} onClick={() => close(true)}>
                  {a.icon}
                  {a.label}
                </a>
              ) : (
                <button
                  key={a.label}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  disabled={a.disabled}
                  className={cn(ITEM, a.danger && "text-red-700 dark:text-red-300")}
                  onClick={() => {
                    // Focus returns first, so a dialog opened by this item hands focus back to the button when it closes.
                    close(true);
                    a.onSelect?.();
                  }}
                >
                  {a.icon}
                  {a.label}
                </button>
              )
            )}
          </div>,
          document.body
        )}
    </>
  );
}
