"use client";

import { useCallback, useEffect, useState } from "react";
import { FileText, Landmark, Loader2, Receipt } from "lucide-react";
import { useFormat } from "@/components/i18n/provider";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { DialogFooter } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { LoadMore, usePagedList } from "@/components/ui/load-more";
import { api } from "@/components/finance/shared";
import { fmtDate } from "@/lib/money/format";
import { fmtMinorMoney as fmtMoney, minorToText } from "@/lib/money/minor";
import { cn } from "@/lib/utils";
import { DEFAULT_THANK_YOU, TEMPLATE_VARS, type ThankYouTemplates } from "@/lib/fundraising/pure";
import type { ReceiptDTO } from "@/lib/fundraising/receipts";
import type { GiftAidSummary } from "@/lib/fundraising/gift-aid";
import type { FundSettings } from "@/lib/fundraising/settings";
import { label, minorOf, type Notify } from "./shared";

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

/* ───────────────────────────── Receipts ───────────────────────────── */

export function ReceiptsTab({ notify }: { notify: Notify }) {
  const [kind, setKind] = useState("");
  const [year, setYear] = useState(String(new Date().getUTCFullYear() - 1));
  const [busy, setBusy] = useState<string | null>(null);
  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const sp = new URLSearchParams();
      if (kind) sp.set("kind", kind);
      if (cursor) sp.set("cursor", cursor);
      const r = await api<{ receipts: ReceiptDTO[]; next_cursor: string | null }>(`/api/fundraising/receipts?${sp}`);
      return { rows: r.receipts, next_cursor: r.next_cursor };
    },
    [kind]
  );
  const list = usePagedList<ReceiptDTO>(fetchPage);
  const { reload } = list;
  useEffect(() => {
    void reload();
  }, [reload]);

  async function act(r: ReceiptDTO, action: "void" | "reissue" | "resend") {
    if (action !== "resend" && !(await confirmDialog({ title: action === "void" ? `Void ${r.number}?` : `Re-issue ${r.number}?`, body: action === "void" ? "The number is kept but the receipt is no longer valid." : "The receipt is voided and a corrected one with a new number is emailed to the donor.", confirmLabel: action === "void" ? "Void" : "Re-issue", tone: "danger" }))) return;
    setBusy(`${r.id}:${action}`);
    try {
      await api(`/api/fundraising/receipts/${r.id}`, { method: "POST", body: JSON.stringify(action === "void" ? { action, reason: "Voided by staff" } : { action }) });
      notify({ tone: "success", text: action === "resend" ? "Receipt emailed again (the old link stops working)." : action === "void" ? "Receipt voided." : "Corrected receipt issued." });
      void reload();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Action failed" });
    } finally {
      setBusy(null);
    }
  }
  async function annual() {
    setBusy("annual");
    try {
      const r = await api<{ issued: number; existing: number }>("/api/fundraising/receipts", { method: "POST", body: JSON.stringify({ action: "annual", year: Number(year) }) });
      notify({ tone: "success", text: r.issued === 0 ? (r.existing ? `Nothing new to issue for ${year}: ${r.existing} already existed.` : `No donors need an annual receipt for ${year}.`) : `${r.issued} annual receipt${r.issued === 1 ? "" : "s"} issued${r.existing ? `, ${r.existing} already existed` : ""}.` });
      void reload();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Could not issue annual receipts" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label="Kind" className="w-44">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">All receipts</option><option value="single">Per gift</option><option value="annual">Annual</option>
          </Select>
        </Field>
        <div className="flex items-end gap-2">
          <Field label="Tax year" className="w-28"><Input inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, "").slice(0, 4))} /></Field>
          <Button variant="outline" touch onClick={() => void annual()} disabled={busy === "annual" || year.length !== 4}>{busy === "annual" && spinner} Issue annual receipts</Button>
        </div>
      </div>
      <p className="text-xs text-muted-foreground">Annual receipts are also issued automatically each January (April for India&apos;s financial year).</p>
      {list.loading ? <Loading label="Loading receipts…" /> : list.error ? <ErrorState message={list.error} onRetry={() => void reload()} /> : list.rows.length === 0 ? (
        <Empty icon={<Receipt className="h-5 w-5" aria-hidden />} title="No receipts yet" text="Every completed gift gets a numbered receipt by email." />
      ) : (
        <>
          <TableScroller label="Receipts">
            <table className="w-full min-w-[820px] text-sm">
              <thead className={THEAD}>
                <tr><th className={TH}>Number</th><th className={TH}>Donor</th><th className={TH}>Kind</th><th className={TH}>Issued</th><th className={cn(TH, "text-end")}>Amount</th><th className={TH}><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.rows.map((r) => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap px-3 py-2"><a className="font-medium underline underline-offset-4" href={`/api/fundraising/receipts/${r.id}?format=pdf`} target="_blank" rel="noopener noreferrer">{r.number}</a>{r.status === "void" && <Pill tone="neutral" className="ms-1">Void</Pill>}</td>
                    <td className="max-w-[14rem] truncate px-3 py-2">{r.donor_name}</td>
                    <td className="px-3 py-2">{r.kind === "annual" ? `Annual ${r.tax_year}` : "Gift"}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-xs text-muted-foreground">{fmtDate(r.issued_at)}{r.emailed_at ? " · emailed" : ""}</td>
                    <td className="px-3 py-2 text-end tabular-nums">{fmtMoney(r.amount_minor, r.currency)}</td>
                    <td className="px-3 py-2">
                      <div className="flex justify-end gap-1">
                        {r.status === "issued" && <Button size="sm" variant="outline" touch onClick={() => void act(r, "resend")} disabled={busy !== null}>Resend</Button>}
                        {!r.replaced_by_id && <Button size="sm" variant="outline" touch onClick={() => void act(r, "reissue")} disabled={busy !== null}>Re-issue</Button>}
                        {r.status === "issued" && <Button size="sm" variant="outline" touch onClick={() => void act(r, "void")} disabled={busy !== null}>Void</Button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroller>
          <LoadMore hasMore={Boolean(list.cursor)} loading={list.loadingMore} count={list.rows.length} noun="receipts" onMore={list.more} />
        </>
      )}
    </div>
  );
}

/* ───────────────────────────── Gift Aid ───────────────────────────── */

const REASON: Record<string, string> = {
  not_enabled: "Gift Aid is off",
  no_declaration: "No declaration",
  not_gbp: "Not in GBP",
  not_succeeded: "Not completed",
  missing_name: "Missing name",
  missing_address: "Missing house name or number",
  invalid_postcode: "Postcode is not a UK postcode",
  already_claimed: "Already claimed",
  zero_amount: "Zero amount",
};

export function GiftAidTab({ notify }: { notify: Notify }) {
  const [s, setS] = useState<GiftAidSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      setS(await api<GiftAidSummary>("/api/fundraising/gift-aid"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load Gift Aid");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function claim() {
    setBusy("claim");
    try {
      await api("/api/fundraising/gift-aid", { method: "POST" });
      notify({ tone: "success", text: "Claim prepared. Download the CSV and upload it to HMRC Charities Online." });
      void load();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Could not prepare a claim" });
    } finally {
      setBusy(null);
    }
  }
  async function act(id: string, action: "submit" | "discard") {
    if (action === "discard" && !(await confirmDialog({ title: "Discard this draft claim?", body: "Its gifts become claimable again.", confirmLabel: "Discard", tone: "danger" }))) return;
    setBusy(`${id}:${action}`);
    try {
      await api(`/api/fundraising/gift-aid/${id}`, { method: "POST", body: JSON.stringify({ action }) });
      void load();
    } catch (e) {
      notify({ tone: "error", text: e instanceof Error ? e.message : "Action failed" });
    } finally {
      setBusy(null);
    }
  }

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!s) return <Loading label="Loading Gift Aid…" />;
  return (
    <div className="space-y-4">
      {!s.enabled && <Banner tone="info">Gift Aid is for UK charities registered with HMRC. Turn it on in Settings to offer the declaration on GBP campaigns.</Banner>}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-border p-4"><p className="text-xs text-muted-foreground">Eligible gifts</p><p className="text-2xl font-semibold tabular-nums">{s.eligible_count}</p></div>
        <div className="rounded-lg border border-border p-4"><p className="text-xs text-muted-foreground">Donated</p><p className="text-2xl font-semibold tabular-nums">{fmtMoney(s.eligible_total_minor, "GBP")}</p></div>
        <div className="rounded-lg border border-border p-4"><p className="text-xs text-muted-foreground">Gift Aid to claim (25%)</p><p className="text-2xl font-semibold tabular-nums">{fmtMoney(s.claimable_minor, "GBP")}</p></div>
      </div>
      <Button touch onClick={() => void claim()} disabled={!s.enabled || s.eligible_count === 0 || busy === "claim"}>{busy === "claim" ? spinner : <Landmark className="h-4 w-4" aria-hidden />} Prepare claim</Button>
      {s.ineligible.length > 0 && (
        <section aria-labelledby="ga-inelig" className="space-y-2">
          <h3 id="ga-inelig" className="text-sm font-semibold">Declared but not claimable</h3>
          <ul className="divide-y divide-border rounded-md border border-border text-sm">
            {s.ineligible.map((x) => <li key={x.donation_id} className="flex justify-between gap-2 p-2"><span className="truncate">{x.donor_name ?? "Donor"}</span><span className="text-muted-foreground">{REASON[x.reason] ?? x.reason}</span></li>)}
          </ul>
        </section>
      )}
      <section aria-labelledby="ga-claims" className="space-y-2">
        <h3 id="ga-claims" className="text-sm font-semibold">Claims</h3>
        {s.claims.length === 0 ? <p className="text-sm text-muted-foreground">No claims yet.</p> : (
          <ul className="divide-y divide-border rounded-md border border-border text-sm">
            {s.claims.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <p className="font-medium">{fmtDate(c.period_start)} – {fmtDate(c.period_end)} <StatusPill status={c.status} map={{ draft: "warning", submitted: "success" }} label={label(c.status)} /></p>
                  <p className="text-xs text-muted-foreground">{c.donation_count} gifts · {fmtMoney(c.total_minor, "GBP")} donated · {fmtMoney(c.claim_value_minor, "GBP")} Gift Aid</p>
                </div>
                <div className="flex gap-1">
                  <Button asChild size="sm" variant="outline" touch><a href={`/api/fundraising/gift-aid/${c.id}`}><FileText className="h-4 w-4" aria-hidden /> CSV</a></Button>
                  {c.status === "draft" && <Button size="sm" variant="outline" touch onClick={() => void act(c.id, "submit")} disabled={busy !== null}>Mark submitted</Button>}
                  {c.status === "draft" && <Button size="sm" variant="outline" touch onClick={() => void act(c.id, "discard")} disabled={busy !== null}>Discard</Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ───────────────────────────── Settings ───────────────────────────── */

export function SettingsTab({ notify }: { notify: Notify }) {
  const [s, setS] = useState<FundSettings | null>(null);
  const [preview, setPreview] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tpl, setTpl] = useState<ThankYouTemplates>(DEFAULT_THANK_YOU);
  const [fee, setFee] = useState("2.9");
  const [fixed, setFixed] = useState("0.30");
  const { currency } = useFormat();

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ settings: FundSettings; legal_preview: string }>("/api/fundraising/settings");
      setS(r.settings);
      setPreview(r.legal_preview);
      setTpl(r.settings.thank_you);
      setFee(String(r.settings.fee_pct_bp / 100));
      setFixed(minorToText(r.settings.fee_fixed_minor, currency));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load settings");
    }
  }, [currency]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!s) return <Loading label="Loading settings…" />;
  const set = <K extends keyof FundSettings>(k: K, v: FundSettings[K]) => setS({ ...s, [k]: v });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!s) return;
    setBusy(true);
    try {
      await api("/api/fundraising/settings", {
        method: "PUT",
        body: JSON.stringify({
          receipt_country: s.receipt_country, legal_name: s.legal_name, registration_number: s.registration_number, tax_id: s.tax_id, registration_valid_until: s.registration_valid_until,
          address: s.address, signatory_name: s.signatory_name, receipt_prefix: s.receipt_prefix, legal_text: s.legal_text, fee_pct_bp: Math.round((Number(fee) || 0) * 100), fee_fixed_minor: minorOf(fixed, currency),
          gift_aid_enabled: s.gift_aid_enabled, hmrc_charity_ref: s.hmrc_charity_ref, annual_receipts: s.annual_receipts, per_gift_receipts: s.per_gift_receipts, thank_you: tpl,
        }),
      });
      notify({ tone: "success", text: "Fundraising settings saved." });
      void load();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not save" });
    } finally {
      setBusy(false);
    }
  }

  const regLabel = s.receipt_country === "IN" ? "80G registration number" : s.receipt_country === "UK" ? "Charity number" : s.receipt_country === "US" ? "State registration (optional)" : "Registration number";
  const taxLabel = s.receipt_country === "IN" ? "PAN" : s.receipt_country === "US" ? "EIN" : "Tax ID";
  return (
    <form onSubmit={save} className="max-w-3xl space-y-6">
      <section aria-labelledby="fs-receipts" className="space-y-3">
        <h3 id="fs-receipts" className="text-sm font-semibold">Receipts</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Country rules">
            <Select value={s.receipt_country} onChange={(e) => set("receipt_country", e.target.value as FundSettings["receipt_country"])}>
              <option value="US">United States (501(c)(3))</option><option value="IN">India (80G)</option><option value="UK">United Kingdom (Gift Aid)</option><option value="OTHER">Other</option>
            </Select>
          </Field>
          <Field label="Legal name"><Input value={s.legal_name ?? ""} onChange={(e) => set("legal_name", e.target.value)} maxLength={200} /></Field>
          <Field label={regLabel}><Input value={s.registration_number ?? ""} onChange={(e) => set("registration_number", e.target.value)} maxLength={100} /></Field>
          <Field label={taxLabel}><Input value={s.tax_id ?? ""} onChange={(e) => set("tax_id", e.target.value)} maxLength={60} /></Field>
          {s.receipt_country === "IN" && <Field label="80G valid until"><Input value={s.registration_valid_until ?? ""} onChange={(e) => set("registration_valid_until", e.target.value)} maxLength={40} placeholder="e.g. AY 2026-27" /></Field>}
          <Field label="Receipt prefix" hint="Numbers look like PREFIX-2026-000001"><Input value={s.receipt_prefix} onChange={(e) => set("receipt_prefix", e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10))} /></Field>
          <Field label="Authorised signatory"><Input value={s.signatory_name ?? ""} onChange={(e) => set("signatory_name", e.target.value)} maxLength={120} /></Field>
        </div>
        <Field label="Address"><Textarea value={s.address ?? ""} onChange={(e) => set("address", e.target.value)} rows={2} maxLength={500} /></Field>
        <Field label="Custom legal text" hint="Leave blank to use the standard wording."><Textarea value={s.legal_text ?? ""} onChange={(e) => set("legal_text", e.target.value)} rows={3} maxLength={3000} /></Field>
        {preview && <p className="rounded-md bg-secondary/40 p-3 text-xs text-muted-foreground"><span className="font-medium text-foreground">On receipts now: </span>{preview}</p>}
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          <Checkbox checked={s.per_gift_receipts} onChange={(e) => set("per_gift_receipts", e.target.checked)} label="Receipt every gift" />
          <Checkbox checked={s.annual_receipts} onChange={(e) => set("annual_receipts", e.target.checked)} label="Send annual summaries" />
        </div>
        <p className="text-xs text-muted-foreground">Default wording is not tax advice; confirm it with your adviser.</p>
      </section>

      <section aria-labelledby="fs-fees" className="space-y-3">
        <h3 id="fs-fees" className="text-sm font-semibold">Processing fee estimate</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Percentage (%)"><Input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} /></Field>
          <Field label="Fixed per charge"><Input inputMode="decimal" value={fixed} onChange={(e) => setFixed(e.target.value)} /></Field>
        </div>
      </section>

      <section aria-labelledby="fs-ga" className="space-y-3">
        <h3 id="fs-ga" className="text-sm font-semibold">Gift Aid (UK)</h3>
        <Checkbox checked={s.gift_aid_enabled} onChange={(e) => set("gift_aid_enabled", e.target.checked)} label="Offer the Gift Aid declaration on GBP campaigns" />
        <Field label="HMRC charity reference"><Input value={s.hmrc_charity_ref ?? ""} onChange={(e) => set("hmrc_charity_ref", e.target.value)} maxLength={40} /></Field>
      </section>

      <section aria-labelledby="fs-ty" className="space-y-3">
        <h3 id="fs-ty" className="text-sm font-semibold">Thank-you emails</h3>
        <p className="text-xs text-muted-foreground">Placeholders: {TEMPLATE_VARS.map((v) => `{{${v}}}`).join(", ")}</p>
        {(["one_time", "recurring", "tribute"] as const).map((k) => (
          <fieldset key={k} className="space-y-2 rounded-md border border-border p-3">
            <legend className="px-1 text-xs font-medium">{k === "one_time" ? "One-off gift" : k === "recurring" ? "Regular gift" : "Tribute notice"}</legend>
            <Field label="Subject"><Input value={tpl[k].subject} onChange={(e) => setTpl({ ...tpl, [k]: { ...tpl[k], subject: e.target.value } })} maxLength={200} /></Field>
            <Field label="Body"><Textarea value={tpl[k].body} onChange={(e) => setTpl({ ...tpl, [k]: { ...tpl[k], body: e.target.value } })} rows={5} maxLength={5000} /></Field>
          </fieldset>
        ))}
      </section>
      <DialogFooter>
        <Button type="submit" touch disabled={busy}>{busy && spinner} Save settings</Button>
      </DialogFooter>
    </form>
  );
}
