"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDebouncedValue } from "@/components/ui/hooks";
import { Input } from "@/components/ui/input";

export interface PickedContact {
  id: string;
  full_name: string;
  email?: string | null;
}

/** Search-as-you-type contact field. */
export function ContactPicker({ value, onChange, id }: { value: PickedContact | null; onChange: (c: PickedContact | null) => void; id?: string }) {
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 250);
  const [results, setResults] = useState<PickedContact[]>([]);
  useEffect(() => {
    if (value || dq.trim().length < 2) {
      setResults([]);
      return;
    }
    let live = true;
    fetch(`/api/crm/contacts?q=${encodeURIComponent(dq.trim())}&limit=8`)
      .then((r) => r.json())
      .then((d: { contacts?: PickedContact[] }) => live && setResults(d.contacts ?? []))
      .catch(() => live && setResults([]));
    return () => {
      live = false;
    };
  }, [dq, value]);
  if (value) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-md border border-border px-3 py-1 text-sm sm:min-h-0">
        <span className="min-w-0 truncate"><span className="font-medium">{value.full_name}</span>{value.email && <span className="text-muted-foreground"> · {value.email}</span>}</span>
        <Button type="button" variant="ghost" size="icon-sm" touch aria-label="Clear contact" onClick={() => onChange(null)}><X className="h-4 w-4" aria-hidden /></Button>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Input id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or email" aria-label="Search contacts" autoComplete="off" />
      {results.length > 0 && (
        <ul className="max-h-48 overflow-auto rounded-md border border-border" aria-label="Matching contacts">
          {results.map((c) => (
            <li key={c.id}>
              <button type="button" className="block min-h-11 w-full px-3 py-2 text-start text-sm hover:bg-secondary/60 focus-visible:bg-secondary/60 focus-visible:outline-none sm:min-h-0" onClick={() => onChange(c)}>
                <span className="font-medium">{c.full_name}</span>{c.email && <span className="text-muted-foreground"> · {c.email}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
