"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useDebouncedValue } from "@/components/ui/hooks";
import { LOOKUP_NOUN, typedValue, type LookupItem, type LookupKind } from "@/lib/lookup/kinds";

async function lookup(kind: LookupKind, params: Record<string, string>, signal?: AbortSignal): Promise<LookupItem[]> {
  const res = await fetch(`/api/lookup?${new URLSearchParams({ kind, ...params })}`, { signal });
  if (!res.ok) {
    const d = (await res.json().catch(() => null)) as { detail?: unknown } | null;
    throw new Error(res.status === 403 ? "You do not have access to these." : typeof d?.detail === "string" ? d.detail : "Could not search just now. Try again.");
  }
  return ((await res.json()) as { items?: LookupItem[] }).items ?? [];
}

/** The second line of a choice: its details, then its date in the reader's own format. */
export function lookupLine(i: Pick<LookupItem, "detail" | "at">): string {
  return [i.detail, i.at ? new Date(i.at).toLocaleDateString(undefined, { dateStyle: "medium" }) : null].filter(Boolean).join(" · ");
}

const lostLabel = (value: string, noun: string) => typedValue(value) ?? `This ${noun} can no longer be found`;

/**
 * Pick one thing by typing its name or number. It opens on the newest few, so there is nothing to know in advance.
 * Keyboard: type, arrow keys to move, Enter to choose, Escape to close.
 *
 * Use it as the only child of `<Field>`, or give it an `id` that a label points at.
 */
export function RecordPicker({ kind, value, onChange, id, disabled, required, placeholder, ...aria }: {
  kind: LookupKind;
  value: string;
  onChange: (id: string, item: LookupItem | null) => void;
  id?: string;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean;
}) {
  const auto = useId();
  const inputId = id ?? auto;
  const listId = `${inputId}-list`;
  const noun = LOOKUP_NOUN[kind];
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [results, setResults] = useState<LookupItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  // The text the listed matches are for: while the person is still typing, the list is behind what they typed.
  const [resultsFor, setResultsFor] = useState<string | null>(null);
  const [chosen, setChosen] = useState<{ key: string; item: LookupItem | null } | null>(null);
  const dq = useDebouncedValue(q, 250);
  const inputRef = useRef<HTMLInputElement>(null);
  const changeRef = useRef<HTMLButtonElement>(null);
  // The control swaps between a search box and the choice: keyboard focus follows it instead of falling to the page.
  const moveFocus = useRef(false);
  useEffect(() => {
    if (!moveFocus.current) return;
    (value ? changeRef : inputRef).current?.focus();
    moveFocus.current = false;
  }, [value]);

  const key = `${kind}:${value}`;
  useEffect(() => {
    if (!value || chosen?.key === key) return;
    let live = true;
    void lookup(kind, { ids: value })
      .then((items) => live && setChosen({ key, item: items.find((i) => i.id === value) ?? null }))
      .catch(() => live && setChosen({ key, item: null }));
    return () => {
      live = false;
    };
  }, [key, kind, value, chosen?.key]);

  useEffect(() => {
    if (value || !open) {
      setLoading(false);
      return;
    }
    const text = dq.trim();
    const ctrl = new AbortController();
    setLoading(true);
    setFailed(null);
    lookup(kind, { q: text }, ctrl.signal)
      .then((items) => {
        setResults(items);
        setResultsFor(text);
        setActive(0);
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        setResults([]);
        setFailed(err instanceof Error ? err.message : "Could not search just now. Try again.");
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [dq, value, open, kind]);

  // A different kind of thing starts a fresh list.
  useEffect(() => {
    setQ("");
    setResults([]);
    setResultsFor(null);
  }, [kind]);

  function pick(item: LookupItem) {
    moveFocus.current = true;
    setChosen({ key: `${kind}:${item.id}`, item });
    setQ("");
    setOpen(false);
    onChange(item.id, item);
  }

  if (value) {
    const known = chosen?.key === key ? chosen : null;
    const title = known ? (known.item?.title ?? lostLabel(value, noun)) : "Loading…";
    const line = known?.item ? lookupLine(known.item) : "";
    return (
      <div className="flex min-h-11 min-w-0 items-center justify-between gap-2 rounded-md border border-border bg-secondary/40 px-3 py-1 text-sm sm:min-h-9">
        <span id={inputId} className="min-w-0 truncate" aria-describedby={aria["aria-describedby"]}>
          <span className="font-medium">{title}</span>
          {line && <span className="text-muted-foreground"> · {line}</span>}
        </span>
        {!disabled && (
          <Button ref={changeRef} type="button" variant="ghost" size="icon-sm" touch aria-label={`Change ${noun} (now ${title})`} onClick={() => { moveFocus.current = true; onChange("", null); }}>
            <X className="h-4 w-4" aria-hidden />
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="relative min-w-0">
      <Input
        ref={inputRef}
        id={inputId}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && results[active] ? `${listId}-${active}` : undefined}
        aria-label={aria["aria-label"]}
        aria-describedby={aria["aria-describedby"]}
        aria-invalid={aria["aria-invalid"]}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        required={required}
        value={q}
        placeholder={placeholder ?? `Search for a ${noun}`}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onBlur={() => {
          // Typed text is not a choice: clearing it shows nothing was picked.
          setOpen(false);
          setQ("");
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((a) => Math.max(0, Math.min(results.length - 1, a + 1)));
          } else if (e.key === "ArrowUp" && results.length > 0) {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === "Enter" && open) {
            // Never the form's submit while the list is open, and never a match for text that has since changed.
            e.preventDefault();
            if (resultsFor === q.trim() && results[active]) pick(results[active]);
          } else if (e.key === "Escape" && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
          }
        }}
      />
      {loading && <Loader2 className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden />}
      <ul id={listId} role="listbox" aria-label={`Matching ${noun}s`} hidden={!open} className="absolute z-30 mt-1 max-h-60 w-full min-w-[14rem] overflow-auto rounded-md border border-border bg-card shadow-lg">
        {results.map((i, n) => (
          <li key={i.id} id={`${listId}-${n}`} role="option" aria-selected={n === active}>
            <button
              type="button"
              tabIndex={-1}
              className={cn("block min-h-11 w-full px-3 py-2 text-start text-sm hover:bg-secondary/60 sm:min-h-0", n === active && "bg-secondary/60")}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(i)}
            >
              <span className="font-medium">{i.title}</span>
              {lookupLine(i) && <span className="block truncate text-xs text-muted-foreground">{lookupLine(i)}</span>}
            </button>
          </li>
        ))}
        {results.length === 0 && !loading && resultsFor !== null && (
          <li role="presentation" className="px-3 py-2 text-sm text-muted-foreground">
            {failed ?? (resultsFor ? `No ${noun} matches.` : `There is no ${noun} to pick yet.`)}
          </li>
        )}
        {failed && resultsFor === null && <li role="presentation" className="px-3 py-2 text-sm text-muted-foreground">{failed}</li>}
      </ul>
      <span className="sr-only" role="status">{open && !loading && resultsFor !== null ? `${results.length} found` : ""}</span>
    </div>
  );
}

/**
 * Names for ids already saved (lists, chips), keyed "kind:id". Asks once per id; anything it cannot read is left out,
 * so the caller says something generic instead.
 */
export function useRecordNames(refs: ReadonlyArray<{ kind: LookupKind; id: string }>): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const wanted = [...new Set(refs.filter((r) => r.id && !/[,\s]/.test(r.id)).map((r) => `${r.kind}:${r.id}`))].sort().join(",");
  useEffect(() => {
    const todo = new Map<LookupKind, string[]>();
    for (const k of wanted.split(",")) {
      if (!k || asked.current.has(k)) continue;
      asked.current.add(k);
      const at = k.indexOf(":");
      const kind = k.slice(0, at) as LookupKind;
      todo.set(kind, [...(todo.get(kind) ?? []), k.slice(at + 1)]);
    }
    for (const [kind, ids] of todo) {
      for (let i = 0; i < ids.length; i += 50) {
        void lookup(kind, { ids: ids.slice(i, i + 50).join(",") })
          .then((items) => setNames((prev) => ({ ...prev, ...Object.fromEntries(items.map((x) => [`${kind}:${x.id}`, x.title])) })))
          .catch(() => undefined);
      }
    }
  }, [wanted]);
  return names;
}
