"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Loader2 } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";
import type { BusinessDetails } from "@/lib/business-details";

const link = "rounded-sm font-medium text-foreground underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export default function BusinessDetailsPage() {
  const [form, setForm] = useState<BusinessDetails | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const res = await fetch("/api/orgs/business", { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.details) throw new Error();
      setForm(data.details as BusinessDetails);
      setCanEdit(Boolean(data.canEdit));
    } catch {
      setLoadError("Your business details could not be loaded. Try again.");
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/orgs/business", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(form) });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(typeof data?.error === "string" && data.error.includes(" ") ? data.error : "");
      setNotice({ tone: "success", text: "Saved. New websites and posts will use these words." });
    } catch (err) {
      setNotice({ tone: "error", text: (err as Error).message || "Your changes could not be saved. Try again." });
    } finally {
      setSaving(false);
    }
  }

  const set = (patch: Partial<BusinessDetails>) => setForm((f) => (f ? { ...f, ...patch } : f));

  return (
    <PageContainer title="Business details" description="What your business does, in your own words. AI Studio and the post writer work from this.">
      {loadError ? (
        <ErrorState message={loadError} onRetry={() => void load()} />
      ) : !form ? (
        <SkeletonList count={3} itemClassName="h-20" label="Loading your business details" />
      ) : (
        <form onSubmit={save} className="space-y-4 rounded-xl border border-border bg-card p-4 sm:p-6">
          {notice && (
            <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-0">
              {notice.text}
            </Banner>
          )}
          <fieldset disabled={!canEdit || saving} className="space-y-4">
            <Field label="Description" hint="A few sentences: what you offer and who it is for. A short first sentence becomes the headline of a new website.">
              <Textarea rows={6} maxLength={2000} value={form.description} onChange={(e) => set({ description: e.target.value })} />
            </Field>
            <Field label="Kind of business" hint="For example: Hair salon, Bakery, Plumber.">
              <Input maxLength={80} value={form.kind} onChange={(e) => set({ kind: e.target.value })} />
            </Field>
            <Field label="Town or area" hint="Where your customers are, for example your town or district.">
              <Input maxLength={120} value={form.area} onChange={(e) => set({ area: e.target.value })} />
            </Field>
          </fieldset>
          <Button type="submit" touch disabled={!canEdit || saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
            {saving ? "Saving…" : "Save"}
          </Button>
          <p className="text-xs text-muted-foreground">
            Your name, logo and contact email are under{" "}
            <Link href="/settings/branding" className={link}>
              Branding
            </Link>
            . A website you already made keeps its words until you change them in{" "}
            <Link href="/build" className={link}>
              AI Studio
            </Link>
            .
          </p>
        </form>
      )}
    </PageContainer>
  );
}
