"use client";

import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/components/ui/hooks";
import { fmtMoney } from "@/lib/money/format";
import type { CatalogProduct } from "@/lib/money/catalog-line";

/**
 * The description of a document line, with suggestions from the product and service catalogue as you type. Picking
 * one fills the line (see `fillFromProduct`); typing something that is not in the catalogue works as it always did.
 * Keyboard: arrow keys to move, Enter to choose, Escape to close.
 */
export function CatalogDescription({ value, onText, onPick, id, placeholder, ...aria }: {
  value: string;
  onText: (text: string) => void;
  onPick: (p: CatalogProduct) => void;
  id?: string;
  placeholder?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const auto = useId();
  const inputId = id ?? auto;
  const listId = `${inputId}-list`;
  const [open, setOpen] = useState(false);
  // -1 = nothing highlighted: Enter keeps what was typed.
  const [active, setActive] = useState(-1);
  const [results, setResults] = useState<CatalogProduct[]>([]);
  const [touched, setTouched] = useState(false);
  const dq = useDebouncedValue(value, 250);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const text = dq.trim();
    // Only while the person is typing in this field: opening an existing line searches nothing.
    if (!touched || text.length < 2) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    fetch(`/api/products?order=created&limit=6&q=${encodeURIComponent(text)}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : { products: [] }))
      .then((d: { products?: CatalogProduct[] }) => {
        setResults((d.products ?? []).filter((p) => p.active !== false));
        setActive(-1);
      })
      .catch(() => setResults([]));
    return () => ctrl.abort();
  }, [dq, touched]);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  const showList = open && results.length > 0;
  function pick(p: CatalogProduct) {
    onPick(p);
    setOpen(false);
    setTouched(false);
    setResults([]);
  }

  return (
    <div ref={box} className="relative">
      <Input
        id={inputId}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && active >= 0 ? `${listId}-${active}` : undefined}
        aria-describedby={aria["aria-describedby"]}
        aria-invalid={aria["aria-invalid"]}
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onText(e.target.value);
          setTouched(true);
          setOpen(true);
          setActive(-1);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (!showList) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(results.length - 1, a + 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(-1, a - 1));
          } else if (e.key === "Enter" && results[active]) {
            e.preventDefault();
            pick(results[active]);
          } else if (e.key === "Escape") {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      <ul id={listId} role="listbox" aria-label="Products and services" hidden={!showList} className="absolute z-30 mt-1 max-h-56 w-full min-w-[16rem] overflow-auto rounded-md border border-border bg-card shadow-lg">
        {results.map((p, i) => (
          <li key={p.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
            <button
              type="button"
              tabIndex={-1}
              className={cn("flex min-h-11 w-full items-baseline justify-between gap-3 px-3 py-2 text-start text-sm hover:bg-secondary/60 sm:min-h-0", i === active && "bg-secondary/60")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(p)}
            >
              <span className="min-w-0 truncate font-medium">{p.name}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtMoney(p.unit_price_minor, p.currency)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
