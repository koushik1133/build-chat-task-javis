"use client";

import { useEffect, useId, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDebouncedValue } from "@/components/ui/hooks";
import { Input } from "@/components/ui/input";

export interface JobCustomer {
  id: string;
  full_name: string;
  email?: string | null;
  phone?: string | null;
}

/**
 * Search-as-you-type customer field for the job screens. It reads `/api/jobs/contacts`, which needs only calendar
 * access (the same people who dispatch jobs), so a dispatcher does not need CRM access to name the customer.
 */
export function CustomerPicker({ value, onChange, id, label = "Customer" }: { value: JobCustomer | null; onChange: (c: JobCustomer | null) => void; id?: string; label?: string }) {
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 250);
  const [results, setResults] = useState<JobCustomer[]>([]);
  const [searched, setSearched] = useState(false);
  const listId = useId();

  useEffect(() => {
    if (value || dq.trim().length < 2) {
      setResults([]);
      setSearched(false);
      return;
    }
    let live = true;
    fetch(`/api/jobs/contacts?q=${encodeURIComponent(dq.trim())}`)
      .then((r) => (r.ok ? r.json() : { contacts: [] }))
      .then((d: { contacts?: JobCustomer[] }) => {
        if (!live) return;
        setResults(d.contacts ?? []);
        setSearched(true);
      })
      .catch(() => {
        if (live) setResults([]);
      });
    return () => {
      live = false;
    };
  }, [dq, value]);

  if (value) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-md border border-border px-3 py-1 text-sm sm:min-h-0">
        <span className="min-w-0 truncate">
          <span className="font-medium"><bdi>{value.full_name}</bdi></span>
          {(value.email || value.phone) && <span className="text-muted-foreground"> · <bdi>{value.email ?? value.phone}</bdi></span>}
        </span>
        <Button type="button" variant="ghost" size="icon-sm" touch aria-label={`Remove ${label.toLowerCase()}`} onClick={() => onChange(null)}>
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <Input id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, email or phone" aria-label={`Search ${label.toLowerCase()}`} aria-controls={listId} autoComplete="off" maxLength={100} />
      <div id={listId}>
        {results.length > 0 && (
          <ul className="max-h-48 overflow-auto rounded-md border border-border" aria-label="Matching customers">
            {results.map((c) => (
              <li key={c.id}>
                <button type="button" className="block min-h-11 w-full px-3 py-2 text-start text-sm hover:bg-secondary/60 focus-visible:bg-secondary/60 focus-visible:outline-none sm:min-h-0" onClick={() => onChange(c)}>
                  <span className="font-medium"><bdi>{c.full_name}</bdi></span>
                  {(c.email || c.phone) && <span className="text-muted-foreground"> · <bdi>{c.email ?? c.phone}</bdi></span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {searched && results.length === 0 && (
          <p role="status" className="px-1 text-xs text-muted-foreground">
            No customer matches. Add them under Contacts first.
          </p>
        )}
      </div>
    </div>
  );
}
