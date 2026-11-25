"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, Loader2, Plus, Receipt, Send, Trash2 } from "lucide-react";
import { majorToMinor } from "@/lib/i18n/format";
import { useFormat, useLocale, useT, useTn } from "@/components/i18n/provider";
import { LocalizedError, localizedMessage, publicErrorText } from "@/components/i18n/public-error";
import { RECEIPT_ACCEPT, type ClaimDTO, type ClaimDetail, type ItemInput, type ReceiptSuggestion } from "@/lib/spend/types";
import { ItemForm, type ItemFormConfig } from "./item-form";
import { ViolationPills } from "./shared";

interface CrewSpend {
  enabled: boolean;
  currency: string;
  categories: Array<{ key: string; label: string }>;
  mileage_unit: string;
  vehicles: string[];
  draft: ClaimDetail | null;
  recent: ClaimDTO[];
}

/**
 * Crew mode "Expenses" section: snap a receipt on the phone → confirm the
 * fields → submit the month's claim. Talks to /api/m/[token]/expenses only.
 */
export function CrewExpenses({ token }: { token: string }) {
  const t = useT();
  const tn = useTn();
  const locale = useLocale();
  const { money: formatAmount, date } = useFormat();
  // Claims are stored in hundredths whatever the currency; convert to its own minor unit for display.
  const money = (hundredths: number, currency: string) => formatAmount(majorToMinor(hundredths / 100, currency), currency);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const onNotice = setNotice;
  const base = `/api/m/${encodeURIComponent(token)}/expenses`;
  const [data, setData] = useState<CrewSpend | null>(null);
  const [capture, setCapture] = useState<{ attachmentId: string | null; suggestion: ReceiptSuggestion | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch(base, { cache: "no-store" }).catch(() => null);
    if (res?.ok) setData((await res.json()) as CrewSpend);
  }, [base]);
  useEffect(() => {
    void load();
  }, [load]);

  async function post(body: Record<string, unknown>): Promise<{ claim?: ClaimDetail }> {
    const res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = (await res.json().catch(() => null)) as { claim?: ClaimDetail; detail?: unknown; error?: string } | null;
    if (!res.ok) throw new LocalizedError(publicErrorText(t, locale, res.status, out, {}, "public.expenses.failed"));
    return out ?? {};
  }

  async function snap(file: File | undefined) {
    if (!file) return;
    setBusy("upload");
    try {
      const fd = new FormData();
      fd.set("file", file);
      const res = await fetch(base, { method: "POST", body: fd });
      const out = (await res.json().catch(() => null)) as { attachment_id?: string; suggestion?: ReceiptSuggestion; detail?: unknown; error?: string } | null;
      if (!res.ok || !out?.attachment_id) throw new LocalizedError(publicErrorText(t, locale, res.status, out, {}, "public.expenses.uploadFailed"));
      setCapture({ attachmentId: out.attachment_id, suggestion: out.suggestion ?? null });
    } catch (err) {
      onNotice({ tone: "error", text: localizedMessage(err, t("public.expenses.uploadFailed")) });
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function addItem(item: ItemInput) {
    await post({ action: "add_item", item });
    setCapture(null);
    onNotice({ tone: "ok", text: t("public.expenses.added") });
    await load();
  }

  async function act(key: string, body: Record<string, unknown>, ok: string) {
    setBusy(key);
    try {
      await post(body);
      onNotice({ tone: "ok", text: ok });
      await load();
    } catch (err) {
      onNotice({ tone: "error", text: localizedMessage(err, t("public.expenses.failed")) });
    } finally {
      setBusy(null);
    }
  }

  if (!data || !data.enabled) return null;
  const config: ItemFormConfig = { currency: data.currency, categories: data.categories, vehicles: data.vehicles, mileageUnit: data.mileage_unit, projects: null };
  const draft = data.draft;
  const others = data.recent.filter((c) => c.status !== "draft").slice(0, 3);

  return (
    <div className="mx-auto w-full max-w-xl px-4 pb-10">
    <section aria-labelledby="expenses-heading" className="rounded-2xl border border-border bg-card p-4">
      <h2 id="expenses-heading" className="flex items-center gap-2 text-sm font-semibold">
        <Receipt className="h-4 w-4 text-primary" aria-hidden /> {t("public.expenses.title")}
      </h2>
      {notice && (
        <p role={notice.tone === "error" ? "alert" : "status"} aria-live="polite" className={notice.tone === "ok" ? "mt-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-800 dark:text-emerald-300" : "mt-2 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300"}>
          {notice.text}
        </p>
      )}
      <p className="mt-1 text-sm text-muted-foreground">{draft ? tn("public.expenses.draftSummary", draft.items.length, { title: draft.title, amount: money(draft.total_minor, draft.currency) }) : t("public.expenses.empty")}</p>

      {capture ? (
        <div className="mt-3">
          <ItemForm config={config} suggestion={capture.suggestion} receiptAttachmentId={capture.attachmentId} onSubmit={addItem} onCancel={() => setCapture(null)} idPrefix="crew-item" submitLabel={t("public.expenses.save")} />
        </div>
      ) : (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <input ref={fileRef} type="file" accept={RECEIPT_ACCEPT} capture="environment" className="sr-only" aria-label={t("public.expenses.receiptInput")} onChange={(e) => void snap(e.target.files?.[0])} />
          <button type="button" disabled={busy === "upload"} onClick={() => fileRef.current?.click()} className="flex h-14 items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
            {busy === "upload" ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden /> : <Camera className="h-5 w-5" aria-hidden />} {t("public.expenses.snap")}
          </button>
          <button type="button" onClick={() => setCapture({ attachmentId: null, suggestion: null })} className="flex h-14 items-center justify-center gap-2 rounded-xl border border-border bg-background text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Plus className="h-5 w-5" aria-hidden /> {t("public.expenses.mileageOther")}
          </button>
        </div>
      )}

      {draft && draft.items.length > 0 && (
        <>
          <ul className="mt-3 space-y-2">
            {draft.items.map((i) => (
              <li key={i.id} className="flex items-start justify-between gap-3 rounded-xl border border-border px-3 py-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{i.merchant ?? (i.kind === "mileage" ? t("public.expenses.mileageLine", { distance: i.distance ?? 0, unit: i.distance_unit ?? "" }) : t("public.expenses.perDiemLine", { destination: i.destination ?? "" }))}</p>
                  <p className="text-xs text-muted-foreground">
                    {date(`${i.spent_on}T00:00:00Z`, { timeZone: "UTC" })} · {money(i.amount_minor, draft.currency)}
                  </p>
                  <ViolationPills violations={i.violations} />
                </div>
                <button type="button" aria-label={t("public.expenses.remove")} disabled={busy === i.id} onClick={() => void act(i.id, { action: "delete_item", claim_id: draft.id, item_id: i.id }, t("public.expenses.removed"))} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Trash2 className="h-4 w-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <button type="button" disabled={busy === "submit"} onClick={() => void act("submit", { action: "submit", claim_id: draft.id }, t("public.expenses.submitted"))} className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-border bg-background text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
            {busy === "submit" ? <Loader2 className="h-5 w-5 animate-spin motion-reduce:animate-none" aria-hidden /> : <Send className="h-5 w-5" aria-hidden />} {t("public.expenses.submit")}
          </button>
        </>
      )}

      {others.length > 0 && (
        <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
          {others.map((c) => (
            <li key={c.id}>
              {c.title}: {t(`public.expenses.status.${c.status}`)} · {money(c.status === "draft" ? c.total_minor : c.reimbursable_minor, c.currency)}
            </li>
          ))}
        </ul>
      )}
    </section>
    </div>
  );
}
