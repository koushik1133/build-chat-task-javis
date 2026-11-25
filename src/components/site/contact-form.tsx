"use client";

import { useState } from "react";

const field = "mt-2 block min-h-12 w-full rounded-xl border border-[color:var(--line)] bg-[color:var(--sheet)] px-4 py-2 text-base";

export function ContactForm({ email }: { email: string }) {
  const [state, setState] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [errors, setErrors] = useState<Record<string, string>>({});

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const d = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const bad: Record<string, string> = {};
    if (!d.name?.trim()) bad.name = "Enter your name.";
    if (!/^\S+@\S+\.\S+$/.test(d.email ?? "")) bad.email = "Enter an email address like name@example.com.";
    if ((d.message ?? "").trim().length < 10) bad.message = "Tell us a little more, at least a sentence.";
    setErrors(bad);
    const first = Object.keys(bad)[0];
    if (first) {
      form.querySelector<HTMLElement>(`[name=${first}]`)?.focus();
      return;
    }
    setState("sending");
    try {
      const res = await fetch("/api/site/contact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: d.name, email: d.email, business: d.business || undefined, message: d.message, website: d.website || undefined }) });
      setState(res.ok ? "sent" : "failed");
    } catch {
      setState("failed");
    }
  }

  if (state === "sent") return <p role="status" className="rounded-2xl bg-[color:var(--lake-wash)] p-6 text-lg font-medium">Message received. We will reply to the email you gave.</p>;
  const err = (n: string) => errors[n] ? <p id={`${n}-e`} role="alert" className="mt-1 text-sm font-medium text-[color:var(--thread-ink)]">{errors[n]}</p> : null;
  const aria = (n: string) => ({ "aria-invalid": Boolean(errors[n]), "aria-describedby": errors[n] ? `${n}-e` : undefined });
  return (
    <form noValidate onSubmit={submit} className="grid gap-6">
      <div><label htmlFor="c-name" className="text-sm font-semibold">Your name</label><input id="c-name" name="name" autoComplete="name" maxLength={120} className={field} {...aria("name")} />{err("name")}</div>
      <div><label htmlFor="c-email" className="text-sm font-semibold">Email</label><input id="c-email" name="email" type="email" autoComplete="email" maxLength={200} className={field} {...aria("email")} />{err("email")}</div>
      <div><label htmlFor="c-business" className="text-sm font-semibold">Business, if you like</label><input id="c-business" name="business" autoComplete="organization" maxLength={160} className={field} /></div>
      <div><label htmlFor="c-message" className="text-sm font-semibold">What would you like to fix?</label><textarea id="c-message" name="message" rows={5} maxLength={4000} className={field} {...aria("message")} />{err("message")}</div>
      <div className="hidden" aria-hidden="true"><label htmlFor="c-website">Leave empty</label><input id="c-website" name="website" tabIndex={-1} autoComplete="off" /></div>
      {state === "failed" && <p role="alert" className="text-base font-medium">That did not send. Email us at <a className="underline underline-offset-4" href={`mailto:${email}`}>{email}</a> and we will pick it up.</p>}
      <button type="submit" disabled={state === "sending"} className="kh-cta w-full sm:w-fit">{state === "sending" ? "Sending" : "Send message"}</button>
    </form>
  );
}
