"use client";

import { useState } from "react";
import { Copy, Gift, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT, useTn } from "@/components/i18n/provider";
import { ProgressBar, EmptyNote, Section, humanize, usePortalFormat, useTOr } from "./portal-ui";
import type { PortalLoyalty } from "@/lib/engagement/portal";

/** Portal "Rewards" tab: points balance, tier progress, history and the referral card. */
export function RewardsTab({ loyalty, token }: { loyalty: PortalLoyalty; token?: string }) {
  const t = useT();
  const tn = useTn();
  const tOr = useTOr();
  const f = usePortalFormat();
  const [copied, setCopied] = useState(false);
  const next = loyalty.next_tier;
  const pct = next ? Math.min(100, Math.round((loyalty.lifetime_points / (loyalty.lifetime_points + next.points_to_go)) * 100)) : 100;
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard unavailable */
    }
  }
  return (
    <div className="space-y-4">
      <Section icon={Gift} title={t("public.portal.rewards.title")} id="rw-balance">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="text-3xl font-semibold tabular-nums">
              {f.number(loyalty.balance)} <span className="text-base font-normal text-muted-foreground">{tn("public.portal.rewards.points", loyalty.balance)}</span>
            </div>
            <div className="text-sm text-muted-foreground">
              {loyalty.tier ? t("public.portal.rewards.tierMember", { tier: loyalty.tier }) : t("public.portal.rewards.member")}
              {loyalty.tier_perks ? ` · ${loyalty.tier_perks}` : ""}
            </div>
          </div>
          {loyalty.shop_slug && token && loyalty.balance >= loyalty.min_redeem_points && (
            <Button asChild size="sm" touch><a href={`/shop/${encodeURIComponent(loyalty.shop_slug)}/checkout?pt=${encodeURIComponent(token)}`}>{t("public.portal.rewards.spend")}</a></Button>
          )}
        </div>
        {next ? (
          <div className="mt-4 space-y-1">
            <ProgressBar percent={pct} label={t("public.portal.rewards.progressTo", { tier: next.name })} />
            <p className="text-xs text-muted-foreground">{tn("public.portal.rewards.toGo", next.points_to_go, { points: f.number(next.points_to_go), tier: next.name })}</p>
          </div>
        ) : null}
      </Section>

      {loyalty.referral && (
        <Section icon={Share2} title={t("public.portal.rewards.referTitle")} id="rw-refer">
          <p className="text-sm text-muted-foreground">{t("public.portal.rewards.referText")}</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <code dir="ltr" className="rounded bg-secondary px-2 py-1 text-sm">{loyalty.referral.code}</code>
            {loyalty.referral.url && (
              <Button variant="outline" size="sm" touch onClick={() => void copy(loyalty.referral?.url ?? "")}>
                <Copy className="me-1 h-4 w-4" aria-hidden /> {t(copied ? "public.portal.rewards.copied" : "public.portal.rewards.copyLink")}
              </Button>
            )}
          </div>
        </Section>
      )}

      <Section icon={Gift} title={t("public.portal.rewards.historyTitle")} id="rw-history">
        {loyalty.history.length === 0 ? (
          <EmptyNote text={t("public.portal.rewards.historyNone")} />
        ) : (
          <ul className="divide-y divide-border/60">
            {loyalty.history.map((h) => (
              <li key={h.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <div>
                  <div className="font-medium">{tOr(`public.portal.rewards.kind.${h.kind}`, humanize(h.kind))}{h.note ? ` · ${h.note}` : ""}</div>
                  <div className="text-xs text-muted-foreground">{f.dateOnly(h.created_at)}</div>
                </div>
                <div className={h.points >= 0 ? "tabular-nums text-emerald-600 dark:text-emerald-400" : "tabular-nums text-muted-foreground"}>
                  {f.number(h.points, { signDisplay: "exceptZero" })}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
