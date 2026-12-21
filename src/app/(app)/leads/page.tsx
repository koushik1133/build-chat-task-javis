"use client";

import { useOrigin } from "@/lib/use-origin";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Users, Inbox, Sparkles, Send, CheckCircle2, Code2, Copy, X, Phone, Mail, MessageSquareText, UserCheck, FilePlus2, CalendarPlus, Loader2, ExternalLink,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { InfoTooltip } from "@/components/ui/info-tooltip";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Pill, type Tone } from "@/components/ui/pill";
import { BookDialog, type BookChoice } from "@/components/crm/book-dialog";
import { dialable, type LeadFields } from "@/lib/leads/parse";

/**
 * Lead Inbox: website enquiries, read into who, how to reach them and what they asked, with the next step one click away:
 * reply by email or text, add them as a customer, make a quote, or book them in. The customer record keeps their history.
 */

type Customer = { id: string; full_name: string; lifecycle: string };
type Lead = {
  id: string;
  site_id: string;
  status: string;
  fields: LeadFields;
  research_summary: string | null;
  draft_email_subject: string | null;
  draft_email_body: string | null;
  created_at: string | null;
  sent_at: string | null;
  enriched_at: string | null;
  contact: Customer | null;
};
type Can = { reply: boolean; customer: boolean; quote: boolean; booking: boolean; customers: boolean };
type Notice = { tone: "success" | "error"; text: string; href?: string; hrefLabel?: string };

const STATUS: Record<string, { label: string; tone: Tone }> = {
  new: { label: "New", tone: "info" },
  draft_ready: { label: "Draft ready", tone: "violet" },
  sent: { label: "Replied", tone: "success" },
  converted: { label: "Customer", tone: "success" },
};
const statusOf = (s: string) => STATUS[s] ?? { label: s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " "), tone: "neutral" as Tone };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "");
const linkBtn = "inline-flex min-h-11 items-center gap-1.5 rounded-md border border-border px-3 text-sm font-medium hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9";

async function readError(res: Response, fallback: string): Promise<string> {
  const d = (await res.json().catch(() => null)) as { detail?: string; error?: string } | null;
  return d?.detail ?? (d?.error === "forbidden" ? "Your role cannot do that." : fallback);
}

export default function LeadsPage() {
  const origin = useOrigin();
  const [leads, setLeads] = useState<Lead[]>([]);
  const [can, setCan] = useState<Can>({ reply: false, customer: false, quote: false, booking: false, customers: false });
  const [sites, setSites] = useState<{ id: string; title: string }[]>([]);
  const [selectedSiteId, setSelectedSiteId] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [enrichingId, setEnrichingId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<"customer" | "quote" | "booking" | "reply" | null>(null);

  // Reply composer
  const [replying, setReplying] = useState(false);
  const [channel, setChannel] = useState<"email" | "sms">("email");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  // Booking dialog
  const [booking, setBooking] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);

  const selected = useMemo(() => leads.find((l) => l.id === selectedId) ?? null, [leads, selectedId]);

  const fetchLeads = useCallback(async () => {
    try {
      const res = await fetch("/api/leads/inbox", { cache: "no-store" });
      if (!res.ok) throw new Error(res.status === 403 ? "Your role cannot view the lead inbox." : "Could not load your enquiries.");
      const data = (await res.json()) as { leads: Lead[]; can: Can };
      setLeads(data.leads);
      setCan(data.can);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load your enquiries.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchLeads();
    void (async () => {
      try {
        const r = await fetch("/api/build/sites");
        if (!r.ok) return;
        const res = await r.json();
        if (Array.isArray(res.sites)) {
          setSites(res.sites);
          if (res.sites.length > 0) setSelectedSiteId(res.sites[0].id);
        }
      } catch {
        /* the install box just stays empty */
      }
    })();
  }, [fetchLeads]);

  // Deep link from Home: /leads?lead=<id> opens that enquiry once the list is in.
  useEffect(() => {
    if (loading) return;
    const id = new URLSearchParams(window.location.search).get("lead");
    if (id && leads.some((l) => l.id === id)) setSelectedId(id);
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);

  function open(l: Lead) {
    setSelectedId(l.id);
    setReplying(false);
    setNotice(null);
    setBookingError(null);
  }

  function startReply(l: Lead) {
    const f = l.fields;
    setChannel(f.email ? "email" : "sms");
    setSubject(l.draft_email_subject ?? (f.name ? `Thanks for getting in touch, ${f.name.split(" ")[0]}` : "Thanks for getting in touch"));
    setMessage(l.draft_email_body ?? "");
    setReplying(true);
    setNotice(null);
  }

  async function sendReply(l: Lead) {
    setBusy("reply");
    setNotice(null);
    try {
      const res = await fetch("/api/leads/reply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId: l.id, channel, subject: channel === "email" ? subject : undefined, body: message }),
      });
      if (!res.ok) throw new Error(await readError(res, "Could not send that."));
      setReplying(false);
      setNotice({ tone: "success", text: channel === "email" ? `Email sent to ${l.fields.name ?? l.fields.email}.` : `Text queued for ${l.fields.name ?? l.fields.phone}.` });
      await fetchLeads();
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Could not send that." });
    } finally {
      setBusy(null);
    }
  }

  async function convert(l: Lead, to: "customer" | "quote" | "booking", choice?: BookChoice) {
    setBusy(to);
    setNotice(null);
    setBookingError(null);
    try {
      const res = await fetch("/api/leads/convert", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId: l.id, to, booking: choice ? { startsAt: choice.startsAt, bookingTypeId: choice.bookingTypeId } : undefined }),
      });
      const d = (await res.json().catch(() => null)) as { href?: string; contact?: Customer; quote?: { number: string }; created?: boolean } | null;
      if (!res.ok || !d) {
        const text = await readError(res, "Could not do that. Try again.");
        if (to === "booking") setBookingError(text);
        else setNotice({ tone: "error", text });
        return;
      }
      setBooking(false);
      const who = d.contact?.full_name ?? "them";
      const text =
        to === "quote" ? `Draft quote ${d.quote?.number ?? ""} started for ${who}.`.replace("  ", " ")
        : to === "booking" ? `${who} is booked in.`
        : d.created ? `${who} is now a customer.` : `${who} was already a customer. Linked to this enquiry.`;
      setNotice({ tone: "success", text, href: d.href, hrefLabel: to === "quote" ? "Open quotes" : to === "booking" ? "Open calendar" : "Open their record" });
      await fetchLeads();
    } catch {
      const text = "Could not do that. Check your connection and try again.";
      if (to === "booking") setBookingError(text);
      else setNotice({ tone: "error", text });
    } finally {
      setBusy(null);
    }
  }

  async function enrichLead(l: Lead) {
    setEnrichingId(l.id);
    setNotice(null);
    try {
      const res = await fetch("/api/leads/enrich", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ leadId: l.id }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) throw new Error(data?.error ?? "Could not research this enquiry.");
      await fetchLeads();
    } catch (err) {
      setNotice({ tone: "error", text: err instanceof Error ? err.message : "Could not research this enquiry." });
    } finally {
      setEnrichingId(null);
    }
  }

  function handleCopyEmbed() {
    const code = `<script>
  (function() {
    var s = document.createElement('script');
    s.src = '${origin}/api/leads/widget/${selectedSiteId}/embed.js';
    s.async = true;
    document.head.appendChild(s);
  })();
</script>`;
    void navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="flex h-full w-full flex-col bg-background/50">
      <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-card/50 px-4 backdrop-blur-md sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-orange-500/10 text-orange-500">
            <Inbox className="h-4 w-4" aria-hidden />
          </div>
          <div>
            <h1 className="flex items-center gap-2 text-sm font-semibold">
              Lead Inbox
              <InfoTooltip text="Enquiries from your website forms and chat widget land here with their phone number and message. Reply by email or text, add them as a customer, make a quote or book them in." />
            </h1>
            <p className="text-[10px] text-muted-foreground">Answer enquiries and turn them into customers</p>
          </div>
        </div>
      </header>

      <div className="relative flex flex-1 overflow-hidden">
        <div className="flex-1 overflow-y-auto p-4 scrollbar-thin sm:p-6">
          {notice && !selected && <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>}
          {loadError && <Banner tone="error" onDismiss={() => setLoadError(null)}>{loadError}</Banner>}
          {loading ? (
            <div className="flex items-center justify-center py-20 text-muted-foreground" role="status">
              <span className="animate-pulse motion-reduce:animate-none">Loading enquiries…</span>
            </div>
          ) : leads.length === 0 && !loadError ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-secondary">
                <Users className="h-6 w-6 text-muted-foreground" aria-hidden />
              </div>
              <h3 className="text-lg font-medium">No enquiries yet</h3>
              <p className="mt-1 max-w-sm text-sm text-muted-foreground">When someone fills in a form on your website or uses the chat widget, they appear here with their phone number and message.</p>
            </div>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border bg-card shadow-sm" aria-label="Enquiries">
              {leads.map((l) => {
                const st = statusOf(l.status);
                const f = l.fields;
                return (
                  <li key={l.id} className={selectedId === l.id ? "bg-primary/5" : undefined}>
                    <button type="button" onClick={() => open(l)} aria-current={selectedId === l.id || undefined} className="flex min-h-14 w-full items-start gap-3 px-4 py-3 text-start hover:bg-secondary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-foreground">{f.name || f.email || f.phone || "Unknown"}</span>
                          <Pill tone={st.tone}>{st.label}</Pill>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                          {f.email && <span className="inline-flex items-center gap-1"><Mail className="h-3 w-3" aria-hidden />{f.email}</span>}
                          {f.phone && <span className="inline-flex items-center gap-1"><Phone className="h-3 w-3" aria-hidden /><bdi dir="ltr">{f.phone}</bdi></span>}
                          {f.company && <span>{f.company}</span>}
                        </div>
                        {f.message && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{f.message}</p>}
                      </div>
                      <span className="shrink-0 text-xs text-muted-foreground">{when(l.created_at)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <div className="mt-8 max-w-3xl rounded-xl border border-border bg-card p-4 shadow-sm sm:p-6">
            <div className="mb-4 flex items-center gap-2">
              <Code2 className="h-5 w-5 text-primary" aria-hidden />
              <h2 className="flex items-center gap-2 text-base font-semibold">
                Install Lead Widget
                <InfoTooltip text="Copy and paste this HTML <script> tag into your website (WordPress, Webflow, Shopify, etc.). It renders a floating 'Contact Us' form that sends submissions to this inbox." />
              </h2>
            </div>
            <p className="mb-6 text-sm text-muted-foreground">Drop this one line of code into your website to add a floating contact form. Submissions arrive in this inbox.</p>
            <div className="space-y-4">
              <Field label="Site to link">
                <Select value={selectedSiteId} onChange={(e) => setSelectedSiteId(e.target.value)} className="max-w-sm">
                  {sites.map((s) => (
                    <option key={s.id} value={s.id}>{s.title}</option>
                  ))}
                  {sites.length === 0 && <option value="">No sites available</option>}
                </Select>
              </Field>
              <div className="relative">
                <pre className="overflow-x-auto rounded-lg bg-zinc-950 p-4 font-mono text-[13px] leading-relaxed text-zinc-50" dir="ltr">
                  <code>
{`<script>
  (function() {
    var s = document.createElement('script');
    s.src = '${origin}/api/leads/widget/${selectedSiteId || "SITE_ID"}/embed.js';
    s.async = true;
    document.head.appendChild(s);
  })();
</script>`}
                  </code>
                </pre>
                <Button size="sm" variant="secondary" className="absolute end-2 top-2 h-7 gap-1.5 border-0 bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-white" onClick={handleCopyEmbed} disabled={!selectedSiteId}>
                  {copied ? <CheckCircle2 className="h-3 w-3 text-green-400" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
                  {copied ? "Copied" : "Copy code"}
                </Button>
              </div>
            </div>
          </div>
        </div>

        {selected && (
          <aside aria-label="Enquiry details" className="fixed inset-0 z-40 flex flex-col bg-card sm:static sm:z-auto sm:h-full sm:w-[26rem] sm:shrink-0 sm:border-s sm:border-border sm:shadow-2xl">
            <div className="flex items-center justify-between border-b border-border p-4">
              <h2 className="text-sm font-semibold">Enquiry</h2>
              <button type="button" aria-label="Close" onClick={() => { setSelectedId(null); setReplying(false); setNotice(null); }} className="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 sm:w-8">
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-4 scrollbar-thin sm:p-5">
              {notice && (
                <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
                  {notice.text}
                  {notice.href && <Link href={notice.href} className="ms-2 font-medium underline underline-offset-2">{notice.hrefLabel}</Link>}
                </Banner>
              )}

              <section aria-label="Who">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-lg font-semibold">{selected.fields.name || selected.fields.email || selected.fields.phone || "Unknown"}</p>
                  <Pill tone={statusOf(selected.status).tone}>{statusOf(selected.status).label}</Pill>
                </div>
                {selected.fields.company && <p className="text-sm text-muted-foreground">{selected.fields.company}</p>}
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {selected.created_at ? `Received ${new Date(selected.created_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : ""}
                  {selected.fields.source ? ` · ${selected.fields.source}` : ""}
                </p>

                <div className="mt-3 flex flex-wrap gap-2">
                  {selected.fields.phone ? (
                    <a href={`tel:${dialable(selected.fields.phone)}`} className={linkBtn} aria-label={`Call ${selected.fields.phone}`}>
                      <Phone className="h-4 w-4" aria-hidden /> <bdi dir="ltr">{selected.fields.phone}</bdi>
                    </a>
                  ) : (
                    <span className="text-xs text-muted-foreground">No phone number given.</span>
                  )}
                  {selected.fields.email && (
                    <a href={`mailto:${selected.fields.email}`} className={linkBtn} aria-label={`Email ${selected.fields.email}`}>
                      <Mail className="h-4 w-4" aria-hidden /> <span className="min-w-0 truncate">{selected.fields.email}</span>
                    </a>
                  )}
                </div>
              </section>

              {selected.fields.message && (
                <section aria-label="Message">
                  <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">What they asked</h3>
                  <p className="whitespace-pre-wrap rounded-md bg-muted/50 p-3 text-sm">{selected.fields.message}</p>
                </section>
              )}

              {selected.fields.extra.length > 0 && (
                <section aria-label="More details">
                  <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">More from the form</h3>
                  <dl className="space-y-1 text-sm">
                    {selected.fields.extra.map((e) => (
                      <div key={e.label} className="flex gap-2">
                        <dt className="shrink-0 text-muted-foreground">{e.label}:</dt>
                        <dd className="min-w-0 break-words">{e.value}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}

              {can.customers && (
                <section aria-label="Customer record" className="rounded-lg border border-border p-3">
                  {selected.contact ? (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="min-w-0 text-sm">
                        <span className="font-medium">{selected.contact.full_name}</span>
                        <span className="block text-xs capitalize text-muted-foreground">{selected.contact.lifecycle} · their quotes, bookings and payments are on their record</span>
                      </p>
                      <Link href={`/crm/${encodeURIComponent(selected.contact.id)}`} className={linkBtn}>
                        <ExternalLink className="h-4 w-4" aria-hidden /> Open record
                      </Link>
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">Not a customer yet. Add them to keep their details and history in one place.</p>
                  )}
                </section>
              )}

              <section aria-label="Next step">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Next step</h3>
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="outline" touch disabled={!can.reply || busy !== null || (!selected.fields.email && !selected.fields.phone)} onClick={() => startReply(selected)}>
                    <MessageSquareText className="h-4 w-4" aria-hidden /> Reply
                  </Button>
                  <Button variant="outline" touch disabled={!can.customer || busy !== null || selected.contact?.lifecycle === "customer"} onClick={() => void convert(selected, "customer")}>
                    {busy === "customer" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <UserCheck className="h-4 w-4" aria-hidden />} Add as customer
                  </Button>
                  <Button variant="outline" touch disabled={!can.quote || busy !== null} onClick={() => void convert(selected, "quote")}>
                    {busy === "quote" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <FilePlus2 className="h-4 w-4" aria-hidden />} Make a quote
                  </Button>
                  <Button variant="outline" touch disabled={!can.booking || busy !== null} onClick={() => { setBookingError(null); setBooking(true); }}>
                    <CalendarPlus className="h-4 w-4" aria-hidden /> Book them in
                  </Button>
                </div>
              </section>

              {replying && (
                <form
                  className="space-y-3 rounded-lg border border-border p-3"
                  aria-label="Reply"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void sendReply(selected);
                  }}
                >
                  <div className="flex gap-2" role="group" aria-label="How to reply">
                    <Button type="button" size="sm" touch variant={channel === "email" ? "default" : "outline"} disabled={!selected.fields.email} aria-pressed={channel === "email"} onClick={() => setChannel("email")}>
                      <Mail className="h-4 w-4" aria-hidden /> Email
                    </Button>
                    <Button type="button" size="sm" touch variant={channel === "sms" ? "default" : "outline"} disabled={!selected.fields.phone} aria-pressed={channel === "sms"} onClick={() => setChannel("sms")}>
                      <Phone className="h-4 w-4" aria-hidden /> Text message
                    </Button>
                  </div>
                  {channel === "email" && (
                    <Field label="Subject">
                      <Input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
                    </Field>
                  )}
                  <Field label="Message" hint={channel === "sms" ? `Sent to ${selected.fields.phone}. Keep it short.` : `Sent to ${selected.fields.email}.`}>
                    <Textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={channel === "sms" ? 3 : 6} maxLength={channel === "sms" ? 480 : 2000} required />
                  </Field>
                  <div className="flex gap-2">
                    <Button type="submit" touch disabled={busy !== null || !message.trim() || (channel === "email" && !subject.trim())}>
                      {busy === "reply" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Send className="h-4 w-4" aria-hidden />} Send
                    </Button>
                    <Button type="button" variant="ghost" touch onClick={() => setReplying(false)} disabled={busy !== null}>Cancel</Button>
                  </div>
                </form>
              )}

              <section aria-label="AI research" className="overflow-hidden rounded-xl border border-border">
                <div className="flex items-center justify-between border-b border-border bg-muted/50 px-4 py-2.5">
                  <div className="flex items-center gap-1.5 text-sm font-medium">
                    <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden /> AI research
                  </div>
                  {!selected.research_summary && can.reply && (
                    <Button size="sm" variant="secondary" className="h-8 gap-1 text-xs" onClick={() => void enrichLead(selected)} disabled={enrichingId === selected.id}>
                      {enrichingId === selected.id ? "Researching…" : "Run research"}
                    </Button>
                  )}
                </div>
                <div className="space-y-3 p-4 text-sm leading-relaxed text-muted-foreground">
                  <p className="whitespace-pre-wrap">{selected.research_summary || "No research yet. It looks up their company and drafts a reply for you."}</p>
                  {selected.draft_email_body && (
                    <div className="space-y-1.5 rounded-md border border-border p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide">Drafted reply</p>
                      {selected.draft_email_subject && <p className="font-medium text-foreground">{selected.draft_email_subject}</p>}
                      <p className="whitespace-pre-wrap">{selected.draft_email_body}</p>
                      {can.reply && selected.fields.email && (
                        <Button size="sm" variant="outline" touch onClick={() => startReply(selected)}>Use this draft</Button>
                      )}
                    </div>
                  )}
                </div>
              </section>
            </div>
          </aside>
        )}
      </div>

      {booking && selected && (
        <BookDialog who={selected.fields.name ?? selected.fields.email ?? "this person"} busy={busy === "booking"} error={bookingError} onClose={() => setBooking(false)} onConfirm={(c) => void convert(selected, "booking", c)} />
      )}
    </div>
  );
}
