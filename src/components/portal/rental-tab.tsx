"use client";

import { useCallback, useEffect, useState } from "react";
import { ClipboardCheck, Home, Loader2, Receipt, Wrench } from "lucide-react";
import { useT } from "@/components/i18n/provider";
import { Button } from "@/components/ui/button";
import { Banner, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import type { PortalInspection, PortalRentalData } from "@/lib/property/portal";
import { EmptyNote, Section, useApiErrorText, usePortalFormat, useTOr } from "./portal-ui";

/** Portal "My home" tab: balance and charges, repair requests with photos, and inspections to sign. */
export function RentalTab({ token }: { token: string }) {
  const t = useT();
  const tOr = useTOr();
  const f = usePortalFormat();
  const apiError = useApiErrorText();
  const base = `/api/p/portal/${encodeURIComponent(token)}/rental`;
  const [data, setData] = useState<PortalRentalData | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [reporting, setReporting] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch(base, { cache: "no-store" });
      if (!res.ok) throw new Error("load_failed");
      setData((await res.json()) as PortalRentalData);
    } catch {
      setFailed(true);
    }
  }, [base]);
  useEffect(() => {
    void load();
  }, [load]);

  const send = async (init: RequestInit, done: string): Promise<boolean> => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch(base, { method: "POST", ...init });
      if (!res.ok) {
        setNotice({ tone: "error", text: apiError(res.status, await res.json().catch(() => null), t("public.portal.rental.failed")) });
        return false;
      }
      setNotice({ tone: "success", text: done });
      await load();
      return true;
    } catch {
      setNotice({ tone: "error", text: t("public.portal.rental.failed") });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const json = (body: unknown): RequestInit => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  async function report(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const ok = await send(json({ action: "report", lease_id: reporting, title: String(form.get("title") ?? "").trim(), description: String(form.get("description") ?? "").trim(), priority: form.get("urgent") ? "urgent" : "normal" }), t("public.portal.rental.reported"));
    if (ok) setReporting(null);
  }
  async function addPhoto(requestId: string, file: File | undefined) {
    if (!file) return;
    const form = new FormData();
    form.set("request_id", requestId);
    form.set("photo", file);
    await send({ body: form }, t("public.portal.rental.photoAdded"));
  }

  if (failed && !data) return <ErrorState message={t("public.portal.rental.loadFailed")} onRetry={() => void load()} />;
  if (!data) return <SkeletonList count={3} label={t("public.portal.rental.loading")} />;
  const current = data.leases.find((l) => ["active", "notice", "signed"].includes(l.status)) ?? null;
  return (
    <div className="space-y-4">
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner>}
      {data.leases.map((l) => (
        <Section key={l.id} icon={Home} id={`home-${l.id}`} title={`${l.property_name}, ${l.unit_name}`}>
          <p className="text-sm text-muted-foreground">{l.end_date ? t("public.portal.rental.term", { from: f.dateOnly(l.start_date), to: f.dateOnly(l.end_date) }) : t("public.portal.rental.termOpen", { from: f.dateOnly(l.start_date) })}</p>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
            <div><dt className="text-xs text-muted-foreground">{t("public.portal.rental.rent")}</dt><dd className="tabular-nums">{f.money(l.rent_minor, l.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("public.portal.rental.depositHeld")}</dt><dd className="tabular-nums">{f.money(l.deposit_held_minor, l.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">{t("public.portal.rental.balance")}</dt><dd className="font-semibold tabular-nums">{f.money(Math.max(0, l.balance_minor), l.currency)}</dd></div>
          </dl>
          {l.next_bill && <p className="mt-2 text-sm text-muted-foreground">{t("public.portal.rental.nextBill", { amount: f.money(l.next_bill.amount_minor, l.currency), date: f.dateOnly(l.next_bill.due_date) })}</p>}
          {l.charges.length > 0 && (
            <>
              <h3 className="mb-1 mt-4 flex items-center gap-2 text-sm font-semibold"><Receipt className="h-4 w-4" aria-hidden /> {t("public.portal.rental.charges")}</h3>
              <ul className="divide-y divide-border/60 text-sm">
                {l.charges.slice(0, 12).map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="min-w-0 flex-1 basis-48"><bdi className="block">{c.description}</bdi><span className="text-xs text-muted-foreground">{t("public.portal.rental.due", { date: f.dateOnly(c.due_date) })}</span></span>
                    <span className="ms-auto flex items-center gap-2 tabular-nums">{f.money(c.outstanding_minor || c.amount_minor, l.currency)}{c.pay_path ? <Button asChild size="sm" touch><a href={c.pay_path}>{t("public.portal.rental.pay")}</a></Button> : <Pill tone="success">{t("public.portal.rental.paid")}</Pill>}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>
      ))}
      <Section icon={Wrench} id="repairs-h" title={t("public.portal.rental.repairs")} aside={current && reporting === null ? <Button size="sm" touch onClick={() => setReporting(current.id)}>{t("public.portal.rental.report")}</Button> : undefined}>
        {reporting !== null && (
          <form onSubmit={(e) => void report(e)} className="mb-4 space-y-3 rounded-lg border border-primary/40 p-4">
            <Field label={t("public.portal.rental.what")} required><Input name="title" data-autofocus required minLength={3} maxLength={200} dir="auto" /></Field>
            <Field label={t("public.portal.rental.details")} required><Textarea name="description" required minLength={3} maxLength={4000} rows={3} dir="auto" /></Field>
            <Checkbox name="urgent" label={t("public.portal.rental.urgent")} />
            <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" size="sm" touch onClick={() => setReporting(null)}>{t("public.portal.rental.cancel")}</Button><Button type="submit" size="sm" touch disabled={busy}>{busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />}{t("public.portal.rental.send")}</Button></div>
          </form>
        )}
        {data.repairs.length === 0 ? <EmptyNote text={t("public.portal.rental.noRepairs")} /> : (
          <ul className="divide-y divide-border/60 text-sm">
            {data.repairs.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0"><bdi className="block font-medium">{r.title}</bdi><span className="text-xs text-muted-foreground">{f.relative(r.created_at)}{r.photos > 0 ? ` · ${t("public.portal.rental.photos", { n: r.photos })}` : ""}</span></span>
                <span className="flex items-center gap-2">
                  <Pill tone={r.status === "done" ? "success" : "info"}>{tOr(`public.portal.rental.status.${r.status}`, r.status)}</Pill>
                  {!["done", "declined", "cancelled"].includes(r.status) && (
                    <label className="inline-flex min-h-11 cursor-pointer items-center rounded-md border border-border px-3 text-xs focus-within:ring-2 focus-within:ring-ring">
                      {t("public.portal.rental.addPhoto")}
                      <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" disabled={busy} onChange={(e) => { void addPhoto(r.id, e.target.files?.[0]); e.target.value = ""; }} />
                    </label>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>
      {data.inspections.length > 0 && (
        <Section icon={ClipboardCheck} id="insp-h" title={t("public.portal.rental.inspections")}>
          <ul className="space-y-3">{data.inspections.map((n) => <InspectionItem key={n.id} n={n} busy={busy} onSign={(name) => void send(json({ action: "sign_inspection", inspection_id: n.id, signature: { name, typed_confirm: true } }), t("public.portal.rental.signedOn", { date: f.dateOnly(new Date().toISOString().slice(0, 10)) }))} />)}</ul>
        </Section>
      )}
    </div>
  );
}

function InspectionItem({ n, busy, onSign }: { n: PortalInspection; busy: boolean; onSign: (name: string) => void }) {
  const t = useT();
  const tOr = useTOr();
  const f = usePortalFormat();
  const [name, setName] = useState("");
  const [agreed, setAgreed] = useState(false);
  return (
    <li className="rounded-lg border border-border p-3 text-sm">
      <p className="font-medium">{tOr(`public.portal.rental.kind.${n.kind}`, n.kind)} · <bdi>{n.unit_name}</bdi>{n.completed_at ? ` · ${f.dateOnly(n.completed_at.slice(0, 10))}` : ""}</p>
      <ul className="mt-2 space-y-1">{n.items.map((i, k) => <li key={k} className="flex flex-wrap justify-between gap-2"><bdi>{i.area}</bdi><span className="text-muted-foreground">{i.condition ? tOr(`public.portal.rental.condition.${i.condition}`, i.condition) : ""}{i.note ? <> · <bdi>{i.note}</bdi></> : ""}</span></li>)}</ul>
      {n.notes && <p dir="auto" className="mt-2 whitespace-pre-wrap text-muted-foreground">{n.notes}</p>}
      {n.tenant_signed_at ? <p className="mt-2 text-muted-foreground">{t("public.portal.rental.signedOn", { date: f.dateOnly(n.tenant_signed_at.slice(0, 10)) })}</p> : (
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); onSign(name.trim()); }}>
          <Field label={t("public.portal.rental.signName")} required><Input required maxLength={200} autoComplete="name" dir="auto" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <div><Checkbox required label={t("public.portal.rental.signConfirm")} checked={agreed} onChange={(e) => setAgreed(e.target.checked)} /></div>
          <Button type="submit" size="sm" touch disabled={busy || !agreed || !name.trim()}>{t("public.portal.rental.sign")}</Button>
        </form>
      )}
    </li>
  );
}
