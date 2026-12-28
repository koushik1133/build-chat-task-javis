"use client";

import { useEffect, useState } from "react";
import { Loader2, Store } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/input";
import { Banner } from "@/components/ui/feedback";
import { BUSINESS_TYPE_LIST, getBusinessType } from "@/lib/business-type";

/**
 * Home: tell the workspace what kind of business it is. The menu and Home then lead with the tools that business
 * uses; "Show all tools" in the menu brings everything back. Only people who can change settings see the form.
 */
export function BusinessTypeCard({ current, onChanged }: { current: string | null; onChanged?: () => void }) {
  const [canEdit, setCanEdit] = useState<boolean | null>(null);
  const [choice, setChoice] = useState<string>(current ?? "");
  const [editing, setEditing] = useState(!current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const known = getBusinessType(current);

  useEffect(() => {
    setChoice(current ?? "");
    setEditing(!current);
  }, [current]);

  useEffect(() => {
    let live = true;
    void fetch("/api/business-type", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { canEdit?: boolean } | null) => {
        if (live) setCanEdit(Boolean(d?.canEdit));
      })
      .catch(() => {
        if (live) setCanEdit(false);
      });
    return () => {
      live = false;
    };
  }, []);

  if (canEdit !== true) return null;

  async function save() {
    if (!choice) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/business-type", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type: choice }) });
      if (!res.ok) throw new Error("Could not save that. Try again.");
      setEditing(false);
      window.dispatchEvent(new Event("kh:business-type"));
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5" aria-label="Your business type">
      <header className="mb-3 flex items-center gap-2">
        <span className="text-muted-foreground" aria-hidden><Store className="h-4 w-4" /></span>
        <h2 className="text-sm font-semibold">Your business</h2>
      </header>
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {!editing && known ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-sm">
            <span className="font-medium">{known.label}</span>
            <span className="block text-xs text-muted-foreground">The menu and this page lead with the tools you use. Use &ldquo;Show all tools&rdquo; in the menu to see everything.</span>
          </p>
          <Button size="sm" variant="outline" touch onClick={() => setEditing(true)}>Change</Button>
        </div>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field label="What kind of business is it?" hint="We will put the tools you use first. Nothing is taken away.">
            <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">Choose one…</option>
              {BUSINESS_TYPE_LIST.map((t) => (
                <option key={t.id} value={t.id}>{t.label}</option>
              ))}
            </Select>
          </Field>
          <div className="flex gap-2">
            <Button type="submit" size="sm" touch disabled={!choice || busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Save
            </Button>
            {known && <Button type="button" size="sm" variant="ghost" touch onClick={() => { setEditing(false); setChoice(current ?? ""); }} disabled={busy}>Cancel</Button>}
          </div>
        </form>
      )}
    </section>
  );
}
