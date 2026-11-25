"use client";

import { useState } from "react";
import { KeyRound, Loader2, Plus, X } from "lucide-react";
import { useFormat, useLocale, useT } from "@/components/i18n/provider";
import { publicErrorText } from "@/components/i18n/public-error";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input, Select } from "@/components/ui/input";
import type { MessageKey } from "@/lib/i18n";
import type { GuestStayView } from "@/lib/property/guest";

const DOCS = ["passport", "id_card", "driving_licence", "other"] as const;
const ERRORS: Partial<Record<string, MessageKey>> = { not_found: "public.stay.notFoundText", too_many_guests: "public.stay.err.tooMany" };
interface Row { full_name: string; nationality: string; document_type: string; document_last4: string }

export function GuestBooking({ token, initial }: { token: string; initial: GuestStayView }) {
  const t = useT();
  const locale = useLocale();
  const { money, date } = useFormat();
  const [s, setS] = useState(initial);
  const [rows, setRows] = useState<Row[]>(() => (initial.register.length > 0 ? initial.register.map((g) => ({ full_name: g.full_name, nationality: g.nationality ?? "", document_type: g.document_type ?? "", document_last4: g.document_last4 ?? "" })) : [{ full_name: initial.guest_name, nationality: "", document_type: "", document_last4: "" }]));
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const day = (d: string) => date(`${d}T00:00:00Z`, { dateStyle: "full", timeZone: "UTC" });
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function send(body: Record<string, unknown>, done: string | null) {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(`/api/property/guest/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = (await res.json().catch(() => null)) as { stay?: GuestStayView | null; error?: string } | null;
      if (!res.ok || !data?.stay) {
        setNotice({ tone: "error", text: publicErrorText(t, locale, res.status, data, ERRORS, "public.stay.err.failed") });
        return;
      }
      setS(data.stay);
      setConfirming(false);
      if (done) setNotice({ tone: "success", text: done });
    } catch {
      setNotice({ tone: "error", text: t("public.stay.err.failed") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 px-4 py-8 sm:px-6">
      <header>
        <p className="text-sm text-muted-foreground" dir="ltr">{s.code}</p>
        <h1 className="text-2xl font-semibold tracking-tight">{t("public.stay.yourBooking")}</h1>
        <p className="mt-1 font-medium" role="status">{t(`public.stay.status.${s.status}`)}</p>
      </header>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>}
      <section className="rounded-xl border border-border bg-card p-5">
        <p className="font-semibold"><bdi>{s.property_name}</bdi>, <bdi>{s.unit_name}</bdi></p>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
          <div><dt className="text-muted-foreground">{t("public.stay.arrival")}</dt><dd>{day(s.check_in)}</dd></div>
          <div><dt className="text-muted-foreground">{t("public.stay.departure")}</dt><dd>{day(s.check_out)}</dd></div>
          <div><dt className="text-muted-foreground">{t("public.stay.guests")}</dt><dd>{s.guests}</dd></div>
          <div><dt className="text-muted-foreground">{t("public.stay.line.total")}</dt><dd className="tabular-nums">{money(s.total_minor, s.currency)}</dd></div>
        </dl>
        <p className="mt-3 text-sm text-muted-foreground">{t("public.stay.times", { arrive: s.checkin_time, leave: s.checkout_time })}</p>
        {s.refund_minor > 0 && <p className="mt-2 text-sm">{t("public.stay.refunded", { amount: money(s.refund_minor, s.currency) })}</p>}
        {s.pay_path && <Button asChild touch className="mt-4"><a href={s.pay_path}>{t("public.stay.payNow")}</a></Button>}
      </section>
      {["held", "confirmed", "checked_in"].includes(s.status) && (
        <section aria-labelledby="arr-h" className="rounded-xl border border-border bg-card p-5">
          <h2 id="arr-h" className="flex items-center gap-2 font-semibold"><KeyRound className="h-4 w-4" aria-hidden /> {t("public.stay.arrivalInfo")}</h2>
          {s.status === "held" ? <p className="mt-2 text-sm text-muted-foreground">{t("public.stay.arrivalLater")}</p> : (
            <>{s.address && <p dir="auto" className="mt-2 text-sm">{s.address}</p>}{s.instructions && <p dir="auto" className="mt-2 whitespace-pre-wrap text-sm">{s.instructions}</p>}</>
          )}
        </section>
      )}
      {s.can_register && (
        <section aria-labelledby="reg-h" className="rounded-xl border border-border bg-card p-5">
          <h2 id="reg-h" className="font-semibold">{t("public.stay.registerTitle")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("public.stay.registerText")}</p>
          <form
            className="mt-3 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void send({ action: "register", guests: rows.map((r) => ({ full_name: r.full_name.trim(), nationality: r.nationality.trim() || null, document_type: r.document_type || null, document_last4: r.document_last4.trim() || null })) }, t("public.stay.saved"));
            }}
          >
            {rows.map((r, i) => (
              <div key={i} className="grid gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
                <Field label={t("public.home.name")} required><Input required maxLength={200} dir="auto" value={r.full_name} onChange={(e) => set(i, { full_name: e.target.value })} /></Field>
                <Field label={t("public.stay.nationality")}><Input maxLength={60} dir="auto" value={r.nationality} onChange={(e) => set(i, { nationality: e.target.value })} /></Field>
                <Field label={t("public.stay.docType")}><Select value={r.document_type} onChange={(e) => set(i, { document_type: e.target.value })}><option value="">—</option>{DOCS.map((d) => <option key={d} value={d}>{t(`public.stay.doc.${d}`)}</option>)}</Select></Field>
                <Field label={t("public.stay.docLast4")}><Input maxLength={4} pattern="[A-Za-z0-9]{0,4}" autoComplete="off" dir="ltr" value={r.document_last4} onChange={(e) => set(i, { document_last4: e.target.value })} /></Field>
                {rows.length > 1 && <Button type="button" variant="ghost" size="sm" touch className="w-fit" onClick={() => setRows(rows.filter((_, j) => j !== i))}><X className="h-4 w-4" aria-hidden /> {t("public.stay.removeGuest", { n: i + 1 })}</Button>}
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              {rows.length < s.guests && <Button type="button" variant="outline" touch onClick={() => setRows([...rows, { full_name: "", nationality: "", document_type: "", document_last4: "" }])}><Plus className="h-4 w-4" aria-hidden /> {t("public.stay.addGuest")}</Button>}
              <Button type="submit" touch disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}{t("public.stay.save")}</Button>
            </div>
          </form>
        </section>
      )}
      {s.can_cancel && (
        <section aria-labelledby="can-h" className="rounded-xl border border-border bg-card p-5">
          <h2 id="can-h" className="font-semibold">{t("public.stay.cancelTitle")}</h2>
          {s.paid_minor > 0 && <p className="mt-1 text-sm text-muted-foreground">{t("public.stay.cancelRefund", { amount: money(s.refund_if_cancelled_minor, s.currency) })}</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            {confirming ? (
              <>
                <Button touch variant="destructive" disabled={busy} onClick={() => void send({ action: "cancel" }, null)}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}{t("public.stay.cancelConfirm")}</Button>
                <Button touch variant="outline" disabled={busy} onClick={() => setConfirming(false)}>{t("public.stay.keep")}</Button>
              </>
            ) : (
              <Button touch variant="outline" onClick={() => setConfirming(true)}>{t("public.stay.cancelStart")}</Button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
