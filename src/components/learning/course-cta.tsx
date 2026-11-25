"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input } from "@/components/ui/input";
import type { PublicCourse } from "@/lib/learning/public";

/** Landing-page call to action: buy on the storefront, join a membership plan, or enrol for free. */
export function CourseCta({ orgSlug, courseSlug, access }: { orgSlug: string; courseSlug: string; access: PublicCourse["access"] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [marketing, setMarketing] = useState(false);

  if (access.kind === "buy") {
    const buy = async () => {
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`/api/shop/${encodeURIComponent(access.shop_slug)}/cart`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ product_id: access.product_id, qty: 1 }) });
        if (!res.ok && res.status !== 409) throw new Error("Could not add the course to your cart.");
        window.location.href = `/shop/${encodeURIComponent(access.shop_slug)}/cart`;
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not start checkout.");
        setBusy(false);
      }
    };
    return (
      <div className="space-y-2">
        {error && <Banner tone="error">{error}</Banner>}
        <Button className="w-full" touch disabled={busy} onClick={() => void buy()}>{busy ? "Adding…" : "Buy course"}</Button>
        <p className="text-xs text-muted-foreground">You get access as soon as payment completes.</p>
      </div>
    );
  }
  if (access.kind === "membership") {
    if (access.plans.length === 0) return <p className="text-sm text-muted-foreground">Available to members. Contact us to join.</p>;
    return (
      <div className="space-y-2">
        {access.plans.map((p) => (
          <Button key={p.slug} asChild variant="outline" className="w-full" touch><a href={`/join/${encodeURIComponent(orgSlug)}/${encodeURIComponent(p.slug)}`}>Join {p.name}</a></Button>
        ))}
        <p className="text-xs text-muted-foreground">Members find the course in their customer portal.</p>
      </div>
    );
  }
  if (access.kind === "contact") return <p className="text-sm text-muted-foreground">Enrolment is by invitation. Contact us to take this course.</p>;
  if (done) return <Banner tone="success">{done}</Banner>;
  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        try {
          const res = await fetch(`/api/learn/${encodeURIComponent(orgSlug)}/${encodeURIComponent(courseSlug)}/enroll`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.trim(), email: email.trim(), consent: { marketing } }) });
          const d = (await res.json().catch(() => null)) as { message?: string; detail?: string } | null;
          if (res.status === 429) throw new Error("Too many attempts. Please try again later.");
          if (!res.ok) throw new Error(typeof d?.detail === "string" ? d.detail : "Could not enrol. Please try again.");
          setDone(d?.message ?? "Check your email for your access link.");
        } catch (err) {
          setError(err instanceof Error ? err.message : "Could not enrol.");
        } finally {
          setBusy(false);
        }
      }}
    >
      {error && <Banner tone="error">{error}</Banner>}
      <Field label="Your name" required><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={120} autoComplete="name" /></Field>
      <Field label="Email" required><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={200} autoComplete="email" /></Field>
      <Checkbox checked={marketing} onChange={(e) => setMarketing(e.target.checked)} label="Send me news about new courses" />
      <Button type="submit" className="w-full" touch disabled={busy || !name.trim() || !email.trim()}>{busy ? "Enrolling…" : "Enrol for free"}</Button>
    </form>
  );
}
