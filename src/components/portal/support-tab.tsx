"use client";

import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, LifeBuoy, Loader2, Plus, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { Banner, Loading } from "@/components/ui/feedback";
import { Pill, type Tone } from "@/components/ui/pill";
import { useT } from "@/components/i18n/provider";
import type { MessageKey } from "@/lib/i18n";
import { PORTAL_REPLY_MAX } from "@/lib/helpdesk/reply-text";
import { cn } from "@/lib/utils";
import { usePortalFormat } from "./portal-ui";

/** Client-portal "Support" tab: list the contact's tickets, answer them and open new ones via /api/p/tickets/[token]. */

type PortalTicket = {
  id: string;
  number: string;
  subject: string;
  status: "open" | "pending" | "resolved" | "closed";
  priority: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
};

type PortalMessage = { id: string; author_kind: "you" | "support" | "system"; body: string; created_at: string };

const STATUS_LABEL: Record<PortalTicket["status"], MessageKey> = {
  open: "public.portal.support.status.open",
  pending: "public.portal.support.status.pending",
  resolved: "public.portal.support.status.resolved",
  closed: "public.portal.support.status.closed",
};
const STATUS_TONE: Record<PortalTicket["status"], Tone> = { open: "success", pending: "warning", resolved: "neutral", closed: "neutral" };

type LoadError = "invalid" | "failed";

export function SupportTab({ token }: { token: string }) {
  const t = useT();
  const f = usePortalFormat();
  const [tickets, setTickets] = useState<PortalTicket[] | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/p/tickets/${token}`, { cache: "no-store" });
      if (res.status === 404) {
        setError("invalid");
        setTickets([]);
        return;
      }
      if (!res.ok) throw new Error("load_failed");
      setTickets((await res.json()).tickets ?? []);
    } catch {
      setError("failed");
      setTickets([]);
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // The link in a reply email names its ticket. Taken out of the address once used, so going back shows the list.
  useEffect(() => {
    const url = new URL(window.location.href);
    const linked = url.searchParams.get("ticket");
    if (!linked) return;
    setOpenId(linked);
    url.searchParams.delete("ticket");
    window.history.replaceState(window.history.state, "", url);
  }, []);

  const patchTicket = useCallback((ticket: PortalTicket) => {
    setTickets((prev) => prev?.map((x) => (x.id === ticket.id ? ticket : x)) ?? prev);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      const res = await fetch(`/api/p/tickets/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subject: subject.trim(), body: body.trim() }),
      });
      if (!res.ok) {
        setFormError(t(res.status === 429 ? "public.common.tooManyRequests" : "public.portal.support.sendFailed"));
        return;
      }
      const { ticket } = await res.json();
      setTickets((prev) => [ticket, ...(prev ?? [])]);
      setSubject("");
      setBody("");
      setShowForm(false);
      setNotice(t("public.portal.support.received", { number: ticket.number }));
      window.setTimeout(() => setNotice(null), 8000);
    } catch {
      setFormError(t("public.portal.support.sendFailed"));
    } finally {
      setBusy(false);
    }
  }

  if (openId) return <TicketThread token={token} id={openId} onBack={() => setOpenId(null)} onChange={patchTicket} />;

  return (
    <section className="rounded-xl border border-border bg-card p-5" aria-labelledby="support-heading">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 id="support-heading" className="flex items-center gap-2 text-sm font-semibold">
          <LifeBuoy className="h-4 w-4 text-primary" aria-hidden /> {t("public.portal.support.title")}
        </h2>
        {!showForm && (
          <Button size="sm" touch onClick={() => setShowForm(true)}>
            <Plus className="h-3.5 w-3.5" aria-hidden /> {t("public.portal.support.new")}
          </Button>
        )}
      </div>

      {notice && (
        <Banner tone="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Banner>
      )}

      {showForm && (
        <form onSubmit={submit} className="mb-4 space-y-3 rounded-lg border border-primary/40 p-4" aria-label={t("public.portal.support.formLabel")}>
          <Field label={t("public.portal.support.subject")} required>
            <Input data-autofocus required dir="auto" maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={t("public.portal.support.subjectPlaceholder")} />
          </Field>
          <Field label={t("public.portal.support.details")} required>
            <Textarea required dir="auto" rows={4} maxLength={20000} value={body} onChange={(e) => setBody(e.target.value)} placeholder={t("public.portal.support.detailsPlaceholder")} />
          </Field>
          {formError && (
            <Banner tone="error" onDismiss={() => setFormError(null)} className="mb-0">
              {formError}
            </Banner>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" size="sm" touch onClick={() => setShowForm(false)} disabled={busy}>
              {t("public.portal.support.cancel")}
            </Button>
            <Button type="submit" size="sm" touch disabled={busy || !subject.trim() || !body.trim()}>
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden />} {t("public.portal.support.send")}
            </Button>
          </div>
        </form>
      )}

      {tickets === null ? (
        <Loading label={t("public.portal.support.loading")} className="py-6" />
      ) : error ? (
        <div role="alert" className="text-sm text-destructive">
          {t(error === "invalid" ? "public.portal.linkInvalid" : "public.portal.support.loadFailed")}{" "}
          <button type="button" onClick={() => void load()} className="rounded underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {t("public.portal.support.retry")}
          </button>
        </div>
      ) : tickets.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("public.portal.support.none")}</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {tickets.map((tk) => (
            <li key={tk.id}>
              <button
                type="button"
                onClick={() => setOpenId(tk.id)}
                className="flex min-h-12 w-full items-center justify-between gap-3 rounded-md px-1 py-2 text-start text-sm hover:bg-secondary/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    <span className="me-1.5 text-xs tabular-nums text-muted-foreground">{tk.number}</span>
                    <bdi>{tk.subject}</bdi>
                  </div>
                  <div className="text-xs text-muted-foreground">{t("public.portal.support.updated", { when: f.relative(tk.updated_at) })}</div>
                </div>
                <Pill tone={STATUS_TONE[tk.status]} className="shrink-0">
                  {t(STATUS_LABEL[tk.status])}
                </Pill>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function TicketThread({ token, id, onBack, onChange }: { token: string; id: string; onBack: () => void; onChange: (t: PortalTicket) => void }) {
  const t = useT();
  const f = usePortalFormat();
  const [data, setData] = useState<{ ticket: PortalTicket; messages: PortalMessage[] } | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/p/tickets/${token}?id=${encodeURIComponent(id)}`, { cache: "no-store", signal: ctrl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error("load_failed");
        return res.json();
      })
      .then((d) => setData(d))
      .catch(() => {
        if (ctrl.signal.aborted) return;
        setError(true);
      });
    return () => ctrl.abort();
  }, [token, id]);

  return (
    <section className="rounded-xl border border-border bg-card p-5" aria-labelledby="thread-heading">
      <button
        type="button"
        onClick={onBack}
        className="mb-3 inline-flex min-h-11 items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
      >
        <ArrowLeft className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden /> {t("public.portal.support.allRequests")}
      </button>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {t("public.portal.support.threadLoadFailed")}
        </p>
      ) : !data ? (
        <Loading label={t("public.portal.support.threadLoading")} className="py-6" />
      ) : (
        <>
          <h2 id="thread-heading" className="text-sm font-semibold">
            <span className="me-1.5 text-xs tabular-nums text-muted-foreground">{data.ticket.number}</span>
            <bdi>{data.ticket.subject}</bdi>
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(STATUS_LABEL[data.ticket.status])} · {t("public.portal.support.opened", { when: f.relative(data.ticket.created_at) })}
          </p>
          <ol className="mt-4 space-y-2" aria-label={t("public.portal.support.messages")}>
            {data.messages.length === 0 && <li className="text-xs text-muted-foreground">{t("public.portal.support.noMessages")}</li>}
            {data.messages.map((m) => (
              <li
                key={m.id}
                className={cn(
                  "rounded-lg border px-3 py-2 text-sm",
                  m.author_kind === "you" ? "border-border bg-secondary/40" : m.author_kind === "system" ? "border-dashed border-border text-xs text-muted-foreground" : "border-primary/30 bg-accent/40"
                )}
              >
                <div className="mb-1 text-[11px] text-muted-foreground">
                  <span className="font-medium text-foreground">
                    {t(m.author_kind === "you" ? "public.portal.support.authorYou" : m.author_kind === "system" ? "public.portal.support.authorSystem" : "public.portal.support.authorSupport")}
                  </span>{" "}
                  · <time dateTime={m.created_at}>{f.relative(m.created_at)}</time>
                </div>
                <p dir="auto" className="whitespace-pre-wrap break-words">{m.body}</p>
              </li>
            ))}
          </ol>
          <ReplyBox
            key={id}
            token={token}
            ticket={data.ticket}
            onSent={(ticket, message) => {
              setData((d) => (d ? { ticket, messages: [...d.messages, message] } : d));
              onChange(ticket);
            }}
            onClosed={() => {
              const ticket = { ...data.ticket, status: "closed" as const };
              setData((d) => (d ? { ...d, ticket } : d));
              onChange(ticket);
            }}
          />
        </>
      )}
    </section>
  );
}

function ReplyBox({
  token,
  ticket,
  onSent,
  onClosed,
}: {
  token: string;
  ticket: PortalTicket;
  onSent: (ticket: PortalTicket, message: PortalMessage) => void;
  onClosed: () => void;
}) {
  const t = useT();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !body.trim()) return;
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      const res = await fetch(`/api/p/tickets/${token}/${encodeURIComponent(ticket.id)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: body.trim() }),
      });
      if (res.status === 409) {
        onClosed();
        return;
      }
      if (!res.ok) {
        setError(t(res.status === 429 ? "public.common.tooManyRequests" : "public.portal.support.reply.failed"));
        return;
      }
      const d = (await res.json()) as { ticket: PortalTicket; message: PortalMessage };
      setBody("");
      setSent(true);
      onSent(d.ticket, d.message);
    } catch {
      setError(t("public.portal.support.reply.failed"));
    } finally {
      setBusy(false);
    }
  }

  if (ticket.status === "closed") {
    return (
      <p role="status" className="mt-4 text-sm text-muted-foreground">
        {t("public.portal.support.reply.closed")}
      </p>
    );
  }
  return (
    <form onSubmit={send} className="mt-4 space-y-3 border-t border-border pt-4">
      <Field label={t("public.portal.support.reply.label")} hint={ticket.status === "resolved" ? t("public.portal.support.reply.reopens") : undefined}>
        <Textarea
          required
          dir="auto"
          rows={4}
          maxLength={PORTAL_REPLY_MAX}
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            setSent(false);
          }}
        />
      </Field>
      {error && (
        <Banner tone="error" onDismiss={() => setError(null)} className="mb-0">
          {error}
        </Banner>
      )}
      <div className="flex flex-wrap items-center justify-end gap-3">
        <p role="status" className="text-xs text-muted-foreground">
          {sent ? t("public.portal.support.reply.sent") : ""}
        </p>
        <Button type="submit" size="sm" touch disabled={busy || !body.trim()}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> : <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden />}{" "}
          {t("public.portal.support.reply.send")}
        </Button>
      </div>
    </form>
  );
}
