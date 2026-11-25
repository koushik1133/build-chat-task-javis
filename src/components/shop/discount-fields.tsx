"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Tag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
import { useT } from "@/components/i18n/provider";
import { useMoney } from "@/components/shop/shop-ui";
import { discountProblemLabel } from "@/components/shop/labels";

export interface DiscountPreview {
  discount_minor: number;
  free_shipping: boolean;
  vouchers: Array<{ code: string; name: string; discount_minor: number }>;
  points: { points: number; valueMinor: number } | null;
  gift_card: { last4: string; balance_minor: number; applied_minor: number } | null;
  problems: Array<{ field: "voucher" | "points" | "gift_card"; code: string; message: string }>;
  total_minor: number;
  payable_minor: number;
  currency: string;
}

export interface DiscountSelection {
  voucher_codes: string[];
  points: number;
  gift_card: string;
  portal_token: string;
}

/** sessionStorage keys written by <RefCapture> on any /shop page. */
export const refKey = (org: string) => `kh_ref_${org}`;
export const portalKey = (org: string) => `kh_pt_${org}`;
function readStore(key: string): string {
  try { return window.sessionStorage.getItem(key) ?? ""; } catch { return ""; }
}

/**
 * Voucher, gift card and (for signed-in rewards members) loyalty points inputs
 * with a server-computed preview. Errors are inline and announced; nothing is
 * redeemed until the order is placed.
 */
export function DiscountFields({ org, email, pickup, onChange }: { org: string; email: string; pickup: boolean; onChange: (sel: DiscountSelection, preview: DiscountPreview | null) => void }) {
  const t = useT();
  const money = useMoney();
  const [codeInput, setCodeInput] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [gift, setGift] = useState("");
  const [giftApplied, setGiftApplied] = useState("");
  const [points, setPoints] = useState("");
  const [preview, setPreview] = useState<DiscountPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [portalToken, setPortalToken] = useState("");
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => { setPortalToken(readStore(portalKey(org))); }, [org]);

  const run = useCallback(async (next: { codes: string[]; gift: string; points: number }) => {
    setBusy(true);
    setFailure(null);
    try {
      const res = await fetch(`/api/shop/${encodeURIComponent(org)}/discounts/validate`, {
        method: "POST", headers: { "Content-Type": "application/json" }, credentials: "same-origin",
        body: JSON.stringify({ voucher_codes: next.codes, points: next.points || undefined, gift_card: next.gift || undefined, portal_token: portalToken || undefined, email: email || undefined, pickup }),
      });
      const json = (await res.json().catch(() => ({}))) as DiscountPreview & { error?: string };
      if (!res.ok) { setFailure(t(res.status === 429 ? "public.common.tooManyRequests" : "public.shop.discount.checkFailed")); setPreview(null); cb.current({ voucher_codes: [], points: 0, gift_card: "", portal_token: portalToken }, null); return; }
      setPreview(json);
      // Keep only what the server accepted so a rejected code never reaches checkout.
      const rejectedVoucher = json.problems.some((p) => p.field === "voucher");
      const okCodes = rejectedVoucher ? next.codes.filter((c) => json.vouchers.some((v) => v.code === c.toUpperCase())) : next.codes;
      const okGift = json.gift_card ? next.gift : "";
      const okPoints = json.points ? next.points : 0;
      setCodes(okCodes);
      setGiftApplied(okGift);
      cb.current({ voucher_codes: okCodes, points: okPoints, gift_card: okGift, portal_token: portalToken }, json);
    } catch {
      setFailure(t("public.shop.discount.checkFailed"));
    } finally {
      setBusy(false);
    }
  }, [org, email, pickup, portalToken, t]);

  const problem = (field: "voucher" | "points" | "gift_card") => {
    const p = preview?.problems.find((x) => x.field === field);
    return p ? discountProblemLabel(t, p) : null;
  };

  return (
    <section className="scroll-mb-28 rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="co-discounts">
      <h2 id="co-discounts" className="mb-3 flex items-center gap-2 text-sm font-semibold"><Tag className="h-4 w-4" aria-hidden /> {t("public.shop.discount.title")}</h2>
      <div className="space-y-3">
        <div>
          <Field label={t("public.shop.discount.code")} error={problem("voucher")}>
            <div className="flex gap-2">
              <Input aria-label={t("public.shop.discount.code")} value={codeInput} onChange={(e) => setCodeInput(e.target.value.toUpperCase())} maxLength={40} autoComplete="off" onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (codeInput.trim()) { const next = [...new Set([...codes, codeInput.trim()])]; setCodeInput(""); void run({ codes: next, gift: giftApplied, points: Number(points) || 0 }); } } }} />
              <Button type="button" variant="outline" touch disabled={busy || !codeInput.trim()} onClick={() => { const next = [...new Set([...codes, codeInput.trim()])]; setCodeInput(""); void run({ codes: next, gift: giftApplied, points: Number(points) || 0 }); }}>{t("public.shop.discount.apply")}</Button>
            </div>
          </Field>
          {codes.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-2" aria-label={t("public.shop.discount.appliedCodes")}>
              {codes.map((c) => (
                <li key={c} className="inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-1 text-xs font-medium">
                  {c}
                  <button type="button" aria-label={t("public.shop.discount.removeCode", { code: c })} className="inline-flex h-11 w-8 items-center justify-center rounded hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => void run({ codes: codes.filter((x) => x !== c), gift: giftApplied, points: Number(points) || 0 })}>×</button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <Field label={t("public.shop.discount.giftCard")} error={problem("gift_card")} hint={giftApplied && preview?.gift_card ? t("public.shop.discount.giftApplied", { last4: preview.gift_card.last4, amount: money(preview.gift_card.applied_minor, preview.currency) }) : undefined}>
          <div className="flex gap-2">
            <Input aria-label={t("public.shop.discount.giftCardNumber")} value={gift} onChange={(e) => setGift(e.target.value.toUpperCase())} maxLength={40} autoComplete="off" placeholder="XXXX-XXXX-XXXX-XXXX" dir="ltr" className="font-mono" />
            <Button type="button" variant="outline" touch disabled={busy || !gift.trim()} onClick={() => void run({ codes, gift: gift.trim(), points: Number(points) || 0 })}>{t("public.shop.discount.apply")}</Button>
          </div>
        </Field>
        {portalToken && (
          <Field label={t("public.shop.discount.points")} error={problem("points")} hint={t("public.shop.discount.pointsHint")}>
            <div className="flex gap-2">
              <Input aria-label={t("public.shop.discount.pointsInput")} type="number" min={0} inputMode="numeric" value={points} onChange={(e) => setPoints(e.target.value)} />
              <Button type="button" variant="outline" touch disabled={busy} onClick={() => void run({ codes, gift: giftApplied, points: Number(points) || 0 })}>{t("public.shop.discount.apply")}</Button>
            </div>
          </Field>
        )}
        {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
        <div aria-live="polite" className="text-sm">
          {preview && preview.discount_minor > 0 && <p className="text-emerald-700 dark:text-emerald-400">{t("public.shop.discount.discountApplied", { amount: money(preview.discount_minor, preview.currency) })}</p>}
          {preview?.free_shipping && <p className="text-emerald-700 dark:text-emerald-400">{t("public.shop.discount.freeShipping")}</p>}
        </div>
      </div>
    </section>
  );
}
