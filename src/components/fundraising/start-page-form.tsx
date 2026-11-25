"use client";

import { useState } from "react";
import { Loader2, Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Textarea } from "@/components/ui/input";

/** "Fundraise for this campaign": creates a pending page and emails the owner a confirmation link. */
export function StartPageForm({ org, campaign, currency }: { org: string; campaign: string; currency: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [title, setTitle] = useState("");
  const [goal, setGoal] = useState("500");
  const [story, setStory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/give/${encodeURIComponent(org)}/${encodeURIComponent(campaign)}/pages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner: { name: name.trim(), email: email.trim() }, title: title.trim(), goal_minor: Math.round((Number(goal) || 0) * 100), story_md: story.trim() || null }),
      });
      const data = (await res.json().catch(() => null)) as { error?: string; detail?: string } | null;
      if (!res.ok) {
        if (data?.error === "rate_limited") throw new Error("Too many attempts. Please try again later.");
        if (data?.error === "invalid_body") throw new Error("Please check the details: the title needs 3+ characters and the goal at least 1.");
        throw new Error(data?.detail ?? "Could not start your page.");
      }
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start your page.");
    } finally {
      setBusy(false);
    }
  }

  if (sent) {
    return (
      <div className="rounded-lg border border-border p-4 text-sm" role="status">
        <Mail className="mb-2 h-5 w-5 text-emerald-600" aria-hidden />
        Check your inbox: open the link we sent to {email} within 7 days to publish your page.
      </div>
    );
  }
  if (!open) return <Button variant="outline" touch onClick={() => setOpen(true)}>Start your own fundraising page</Button>;
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-border p-4" aria-label="Start a fundraising page">
      {error && <Banner tone="error">{error}</Banner>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Your name" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="name" /></Field>
        <Field label="Your email" required hint="We email you a link to publish the page."><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} autoComplete="email" /></Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem]">
        <Field label="Page title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} placeholder="e.g. Sam runs 10k for clean water" /></Field>
        <Field label={`Goal (${currency})`} required><Input inputMode="decimal" value={goal} onChange={(e) => setGoal(e.target.value)} /></Field>
      </div>
      <Field label="Why you are fundraising"><Textarea value={story} onChange={(e) => setStory(e.target.value)} rows={3} maxLength={5000} /></Field>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" touch disabled={busy || !name.trim() || !email.trim() || title.trim().length < 3}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Create my page</Button>
        <Button type="button" variant="outline" touch onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
