"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/components/ui/hooks";

export interface PickedCustomer {
  id: string;
  full_name: string;
  email?: string | null;
  phone?: string | null;
  company?: string | null;
}

/** One line for a customer in a list: name, company, email, phone. */
export function customerLine(c: Pick<PickedCustomer, "full_name" | "email" | "phone" | "company">): string {
  return [c.full_name, c.company ? `(${c.company})` : null, c.email, c.phone].filter(Boolean).join(" · ");
}

/**
 * Pick a customer by typing: the whole customer list is searched on the server (name, email, company and the digits
 * of a phone number), eight matches at a time, so nobody is missing from the list however many customers there are.
 * Keyboard: type, arrow keys to move, Enter to choose, Escape to close.
 *
 * Use it as the only child of `<Field>`: it takes the field's `id` and description props.
 */
export function CustomerPicker({ value, onChange, id, disabled, placeholder = "Type a name, email or phone number", emptyText = "No customer matches. Check the spelling, or add them in Contacts first.", ...aria }: {
  value: PickedCustomer | null;
  onChange: (c: PickedCustomer | null) => void;
  id?: string;
  disabled?: boolean;
  placeholder?: string;
  /** Said when nothing matches: screens with their own "New customer" choice point to it. */
  emptyText?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const auto = useId();
  const inputId = id ?? auto;
  const listId = `${inputId}-list`;
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [results, setResults] = useState<PickedCustomer[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // The text the listed matches are for: while the person is still typing, the list is behind what they typed.
  const [resultsFor, setResultsFor] = useState("");
  const dq = useDebouncedValue(q, 250);
  const box = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  // The control swaps between a search box and the chosen customer: keyboard focus follows it instead of falling to the page.
  const moveFocus = useRef<"input" | "change" | null>(null);
  useEffect(() => {
    if (!moveFocus.current) return;
    (value ? changeRef : inputRef).current?.focus();
    moveFocus.current = null;
  }, [value]);

  useEffect(() => {
    const text = dq.trim();
    if (value || text.length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setFailed(false);
    fetch(`/api/crm/contacts?q=${encodeURIComponent(text)}&limit=8`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { contacts?: PickedCustomer[] }) => {
        setResults(d.contacts ?? []);
        setResultsFor(text);
        setActive(0);
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        setResults([]);
        setFailed(true);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [dq, value]);

  // Close when focus leaves the whole control.
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  function pick(c: PickedCustomer) {
    moveFocus.current = "change";
    onChange(c);
    setQ("");
    setOpen(false);
  }

  if (value) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-md border border-border bg-secondary/40 px-3 py-1 text-sm sm:min-h-9">
        <span id={inputId} className="min-w-0 truncate" aria-describedby={aria["aria-describedby"]}>
          <span className="font-medium">{value.full_name}</span>
          {value.email && <span className="text-muted-foreground"> · {value.email}</span>}
          {value.phone && <span className="text-muted-foreground"> · {value.phone}</span>}
        </span>
        {!disabled && (
          <Button ref={changeRef} type="button" variant="ghost" size="icon-sm" touch aria-label={`Change customer (now ${value.full_name})`} onClick={() => { moveFocus.current = "input"; onChange(null); }}>
            <X className="h-4 w-4" aria-hidden />
          </Button>
        )}
      </div>
    );
  }

  const showList = open && q.trim().length >= 2;
  return (
    <div ref={box} className="relative">
      <Input
        ref={inputRef}
        id={inputId}
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showList && results[active] ? `${listId}-${active}` : undefined}
        aria-describedby={aria["aria-describedby"]}
        aria-invalid={aria["aria-invalid"]}
        autoComplete="off"
        disabled={disabled}
        value={q}
        placeholder={placeholder}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && results.length > 0) {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.min(results.length - 1, a + 1));
          } else if (e.key === "ArrowUp" && results.length > 0) {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter" && showList) {
            // Never the form's submit while the list is open, and never a match for text that has since changed.
            e.preventDefault();
            if (resultsFor === q.trim() && results[active]) pick(results[active]);
          } else if (e.key === "Escape" && showList) {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {loading && <Loader2 className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />}
      <ul
        id={listId}
        role="listbox"
        aria-label="Matching customers"
        hidden={!showList}
        className="absolute z-30 mt-1 max-h-60 w-full overflow-auto rounded-md border border-border bg-card shadow-lg"
      >
        {results.map((c, i) => (
          <li key={c.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}>
            <button
              type="button"
              tabIndex={-1}
              className={cn("block min-h-11 w-full px-3 py-2 text-start text-sm hover:bg-secondary/60 sm:min-h-0", i === active && "bg-secondary/60")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(c)}
            >
              <span className="font-medium">{c.full_name}</span>
              <span className="block truncate text-xs text-muted-foreground">{[c.company, c.email, c.phone].filter(Boolean).join(" · ") || "No contact details"}</span>
            </button>
          </li>
        ))}
        {results.length === 0 && !loading && (
          <li role="presentation" className="px-3 py-2 text-sm text-muted-foreground">
            {failed ? "Could not search customers. Try again." : emptyText}
          </li>
        )}
      </ul>
      <span className="sr-only" role="status">{showList && !loading ? `${results.length} customers found` : ""}</span>
    </div>
  );
}
