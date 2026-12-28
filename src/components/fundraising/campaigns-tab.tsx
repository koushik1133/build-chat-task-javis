"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, HandHeart, Loader2, Plus, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Select, Textarea } from "@/components/ui/input";
import { Dialog, DialogFooter, Drawer } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill, StatusPill } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import { PaymentNotice, usePaymentCapabilities } from "@/components/payments/capability";
import { fmtDate } from "@/lib/money/format";
import { fmtMinorMoney as fmtMoney, minorToText } from "@/lib/money/minor";
import type { CampaignDTO, DesignationDTO, MatchDTO } from "@/lib/fundraising/campaigns";
import type { PageDTO } from "@/lib/fundraising/pages";
import { CAMPAIGN_TONE, ProgressBar, label, minorOf, type Notify } from "./shared";
import { useWorkspaceCurrency } from "@/components/i18n/use-workspace-currency";

const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

export function CampaignsTab({ notify }: { notify: Notify }) {
  const [rows, setRows] = useState<CampaignDTO[] | null>(null);
  const [orgSlug, setOrgSlug] = useState<string | null>(null);
  const [funds, setFunds] = useState<DesignationDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CampaignDTO | "new" | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [c, f] = await Promise.all([api<{ campaigns: CampaignDTO[]; org_slug: string | null }>("/api/fundraising/campaigns?limit=100"), api<{ funds: DesignationDTO[] }>("/api/fundraising/funds")]);
      setRows(c.campaigns);
      setOrgSlug(c.org_slug);
      setFunds(f.funds);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load campaigns");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!rows) return <Loading label="Loading campaigns…" />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {orgSlug ? (
          <p className="text-sm text-muted-foreground">
            Public giving page: <a className="font-medium text-foreground underline underline-offset-4" href={`/give/${orgSlug}`} target="_blank" rel="noopener noreferrer">/give/{orgSlug}</a>
          </p>
        ) : <span />}
        <div className="flex gap-2">
          <FundsButton funds={funds} onChanged={() => void load()} notify={notify} />
          <Button touch onClick={() => setEditing("new")}><Plus className="h-4 w-4" aria-hidden /> New campaign</Button>
        </div>
      </div>
      {rows.length === 0 ? (
        <Empty icon={<HandHeart className="h-5 w-5" aria-hidden />} title="No campaigns yet" text="Create a campaign with a goal and story, then share its giving page." action={<Button data-creates touch onClick={() => setEditing("new")}>Create a campaign</Button>} />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((c) => (
            <li key={c.id} className="flex flex-col rounded-lg border border-border bg-card p-4">
              <div className="flex items-start justify-between gap-2">
                <h3 className="min-w-0 font-semibold">
                  <button type="button" className="text-start underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setOpenId(c.id)}>{c.title}</button>
                </h3>
                <StatusPill status={c.status} map={CAMPAIGN_TONE} label={label(c.status)} />
              </div>
              {c.summary && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{c.summary}</p>}
              <ProgressBar className="mt-3" total={c.progress.total_minor} goal={c.goal_minor} currency={c.currency} pct={c.progress.pct} />
              <p className="mt-2 text-xs text-muted-foreground">
                {c.progress.donors} donor{c.progress.donors === 1 ? "" : "s"} · {c.progress.gifts} gift{c.progress.gifts === 1 ? "" : "s"}
                {c.progress.matched_minor > 0 ? ` · ${fmtMoney(c.progress.matched_minor, c.currency)} matched` : ""}
                {c.ends_at ? ` · ends ${fmtDate(c.ends_at)}` : ""}
              </p>
              {c.goal_reached_at && <Pill tone="success" className="mt-2 w-fit">Goal reached</Pill>}
              <div className="mt-auto flex flex-wrap gap-2 pt-4">
                <Button variant="outline" size="sm" touch onClick={() => setOpenId(c.id)}>Details</Button>
                <Button variant="outline" size="sm" touch onClick={() => setEditing(c)}>Edit</Button>
                {orgSlug && <CopyLink url={`/give/${orgSlug}/${c.slug}`} label={`Copy giving link for ${c.title}`} notify={notify} />}
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <CampaignDialog
          campaign={editing === "new" ? null : editing}
          funds={funds}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            notify({ tone: "success", text: "Campaign saved." });
            void load();
          }}
        />
      )}
      {openId && <CampaignDrawer id={openId} onClose={() => setOpenId(null)} onChanged={() => void load()} notify={notify} />}
    </div>
  );
}

function CopyLink({ url, label: aria, notify }: { url: string; label: string; notify: Notify }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="outline"
      size="sm"
      touch
      aria-label={aria}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(`${window.location.origin}${url}`);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          notify({ tone: "error", text: "Could not copy the link" });
        }
      }}
    >
      {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />} {copied ? "Copied" : "Share link"}
    </Button>
  );
}

function CampaignDialog({ campaign, funds, onClose, onSaved }: { campaign: CampaignDTO | null; funds: DesignationDTO[]; onClose: () => void; onSaved: () => void }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const c = campaign;
  const [title, setTitle] = useState(c?.title ?? "");
  const [slug, setSlug] = useState(c?.slug ?? "");
  const [summary, setSummary] = useState(c?.summary ?? "");
  const [story, setStory] = useState(c?.story_md ?? "");
  const [cover, setCover] = useState(c?.cover_url ?? "");
  const [goal, setGoal] = useState(c ? minorToText(c.goal_minor, c.currency) : "");
  const [currency, setCurrency] = useState(c?.currency ?? workspaceCurrency);
  const [status, setStatus] = useState<string>(c?.status ?? "active");
  const [starts, setStarts] = useState(c?.starts_at?.slice(0, 10) ?? "");
  const [ends, setEnds] = useState(c?.ends_at?.slice(0, 10) ?? "");
  const [amounts, setAmounts] = useState((c?.suggested_amounts ?? [2500, 5000, 10000, 25000]).map((n) => minorToText(n, c?.currency ?? workspaceCurrency)).join(", "));
  const [allowCustom, setAllowCustom] = useState(c?.allow_custom ?? true);
  const [monthly, setMonthly] = useState(c ? c.recurring_options.includes("month") : true);
  const [yearly, setYearly] = useState(c ? c.recurring_options.includes("year") : false);
  const payCaps = usePaymentCapabilities();
  const canSaveCards = payCaps?.savedMethods.supported !== false;
  const [coverFees, setCoverFees] = useState(c?.allow_cover_fees ?? true);
  const [tribute, setTribute] = useState(c?.allow_tribute ?? true);
  const [peer, setPeer] = useState(c?.allow_peer_pages ?? false);
  const [fundIds, setFundIds] = useState<string[]>(c?.fund_ids ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const day = (d: string, end = false) => (d ? new Date(`${d}T${end ? "23:59:59" : "00:00:00"}Z`).toISOString() : null);
    const shared = {
      title: title.trim(),
      summary: summary.trim() || null,
      story_md: story.trim() || null,
      cover_url: cover.trim() || null,
      goal_minor: minorOf(goal, currency),
      status,
      starts_at: day(starts),
      ends_at: day(ends, true),
      suggested_amounts: amounts.split(/[,\s]+/).map((a) => minorOf(a, currency)).filter((n) => n > 0).slice(0, 8),
      allow_custom: allowCustom,
      recurring_options: [monthly ? "month" : null, yearly ? "year" : null].filter(Boolean),
      allow_cover_fees: coverFees,
      allow_tribute: tribute,
      allow_peer_pages: peer,
      fund_ids: fundIds,
      default_fund_id: fundIds[0] ?? null,
    };
    try {
      if (c) await api(`/api/fundraising/campaigns/${c.id}`, { method: "PATCH", body: JSON.stringify(shared) });
      else await api("/api/fundraising/campaigns", { method: "POST", body: JSON.stringify({ ...shared, currency: currency.toUpperCase(), ...(slug.trim() ? { slug: slug.trim().toLowerCase() } : {}) }) });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title={c ? `Edit ${c.title}` : "New campaign"} description="Goal, story, giving options and where gifts go." onClose={onClose} size="lg">
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Title" required><Input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={160} /></Field>
          <Field label="Link name" hint={c ? "Fixed once created." : "Optional. Used in the giving link."}><Input value={slug} onChange={(e) => setSlug(e.target.value)} disabled={Boolean(c)} maxLength={60} /></Field>
        </div>
        <Field label="Summary"><Input value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={400} /></Field>
        <Field label="Story" hint="Markdown. Shown on the giving page."><Textarea value={story} onChange={(e) => setStory(e.target.value)} rows={5} maxLength={20000} /></Field>
        <Field label="Cover image URL" hint="https:// address or a site path"><Input value={cover} onChange={(e) => setCover(e.target.value)} maxLength={1000} inputMode="url" /></Field>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Goal" required><Input inputMode="decimal" value={goal} onChange={(e) => setGoal(e.target.value)} required /></Field>
          <Field label="Currency"><Input value={currency} onChange={(e) => setCurrency(e.target.value)} disabled={Boolean(c)} maxLength={3} /></Field>
          <Field label="Starts"><Input type="date" value={starts} onChange={(e) => setStarts(e.target.value)} /></Field>
          <Field label="Ends"><Input type="date" value={ends} onChange={(e) => setEnds(e.target.value)} /></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Suggested amounts" hint="Comma separated, e.g. 25, 50, 100"><Input value={amounts} onChange={(e) => setAmounts(e.target.value)} /></Field>
          <Field label="Status">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="draft">Draft (hidden)</option><option value="active">Active</option><option value="paused">Paused (hidden)</option><option value="ended">Ended</option>
            </Select>
          </Field>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          <Checkbox checked={allowCustom} onChange={(e) => setAllowCustom(e.target.checked)} label="Allow any amount" />
          <PaymentNotice needs={["checkout", "savedMethods"]} caps={payCaps} className="mb-0 sm:col-span-2" />
          {(canSaveCards || monthly) && <Checkbox checked={monthly} onChange={(e) => setMonthly(e.target.checked)} label="Offer monthly giving" />}
          {(canSaveCards || yearly) && <Checkbox checked={yearly} onChange={(e) => setYearly(e.target.checked)} label="Offer yearly giving" />}
          <Checkbox checked={coverFees} onChange={(e) => setCoverFees(e.target.checked)} label="Let donors cover fees" />
          <Checkbox checked={tribute} onChange={(e) => setTribute(e.target.checked)} label="Tribute gifts (in honour / memory)" />
          <Checkbox checked={peer} onChange={(e) => setPeer(e.target.checked)} label="Supporter fundraising pages" />
        </div>
        {funds.length > 0 && (
          <fieldset className="space-y-1">
            <legend className="text-xs font-medium">Funds donors can choose (first is the default)</legend>
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              {funds.filter((f) => f.active).map((f) => (
                <Checkbox key={f.id} checked={fundIds.includes(f.id)} onChange={(e) => setFundIds((l) => (e.target.checked ? [...l, f.id] : l.filter((x) => x !== f.id)))} label={f.name} />
              ))}
            </div>
          </fieldset>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={busy || !title.trim() || !goal.trim()}>{busy && spinner} Save campaign</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}

function FundsButton({ funds, onChanged, notify }: { funds: DesignationDTO[]; onChanged: () => void; notify: Notify }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [restricted, setRestricted] = useState(false);
  const [busy, setBusy] = useState(false);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await api("/api/fundraising/funds", { method: "POST", body: JSON.stringify({ name: name.trim(), restricted }) });
      setName("");
      onChanged();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not add fund" });
    } finally {
      setBusy(false);
    }
  }
  async function toggle(f: DesignationDTO) {
    try {
      await api(`/api/fundraising/funds/${f.id}`, { method: "PATCH", body: JSON.stringify({ active: !f.active }) });
      onChanged();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not update fund" });
    }
  }
  return (
    <>
      <Button variant="outline" touch onClick={() => setOpen(true)}>Funds</Button>
      {open && (
        <Dialog title="Funds and designations" description="Where donors can direct their gift. Restricted funds may only be spent on their purpose." onClose={() => setOpen(false)}>
          <ul className="mb-4 divide-y divide-border rounded-md border border-border">
            {funds.length === 0 && <li className="p-3 text-sm text-muted-foreground">No funds yet: gifts go to general funds.</li>}
            {funds.map((f) => (
              <li key={f.id} className="flex items-center justify-between gap-2 p-3 text-sm">
                <span className="min-w-0 truncate">{f.name} {f.restricted && <Pill tone="violet">Restricted</Pill>} {!f.active && <Pill tone="neutral">Archived</Pill>}</span>
                <Button variant="outline" size="sm" touch onClick={() => void toggle(f)}>{f.active ? "Archive" : "Restore"}</Button>
              </li>
            ))}
          </ul>
          <form onSubmit={add} className="space-y-3">
            <Field label="New fund" required><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required /></Field>
            <Checkbox checked={restricted} onChange={(e) => setRestricted(e.target.checked)} label="Restricted" />
            <DialogFooter>
              <Button type="button" variant="outline" touch onClick={() => setOpen(false)}>Close</Button>
              <Button type="submit" touch disabled={busy || !name.trim()}>{busy && spinner} Add fund</Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    </>
  );
}

interface Detail {
  campaign: CampaignDTO;
  matches: MatchDTO[];
  pages: PageDTO[];
}

function CampaignDrawer({ id, onClose, onChanged, notify }: { id: string; onClose: () => void; onChanged: () => void; notify: Notify }) {
  const workspaceCurrency = useWorkspaceCurrency();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sponsor, setSponsor] = useState("");
  const [ratio, setRatio] = useState("1");
  const [cap, setCap] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ subject: string | null; body: string } | null>(null);
  const [audience, setAudience] = useState("all");
  const [channel, setChannel] = useState("email");

  const load = useCallback(async () => {
    try {
      setD(await api<Detail>(`/api/fundraising/campaigns/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load");
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function addMatch(e: React.FormEvent) {
    e.preventDefault();
    setBusy("match");
    try {
      await api(`/api/fundraising/campaigns/${id}/matches`, { method: "POST", body: JSON.stringify({ sponsor_name: sponsor.trim(), ratio_bp: Math.round((Number(ratio) || 1) * 10000), cap_minor: minorOf(cap, c?.currency ?? workspaceCurrency) }) });
      setSponsor("");
      setCap("");
      await load();
      onChanged();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not add sponsor" });
    } finally {
      setBusy(null);
    }
  }
  async function matchStatus(m: MatchDTO, status: "active" | "paused" | "ended") {
    try {
      await api(`/api/fundraising/matches/${m.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await load();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not update" });
    }
  }
  async function pageStatus(p: PageDTO, status: "active" | "hidden") {
    try {
      await api(`/api/fundraising/pages/${p.id}`, { method: "PATCH", body: JSON.stringify({ status }) });
      await load();
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not update page" });
    }
  }
  async function appeal() {
    setBusy("appeal");
    setDraft(null);
    try {
      const r = await api<{ draft: { subject: string | null; body: string } }>(`/api/fundraising/campaigns/${id}/appeal`, { method: "POST", body: JSON.stringify({ audience, channel }) });
      setDraft(r.draft);
    } catch (err) {
      notify({ tone: "error", text: err instanceof Error ? err.message : "Could not draft an appeal" });
    } finally {
      setBusy(null);
    }
  }

  const c = d?.campaign;
  return (
    <Drawer
      labelledBy="fund-campaign-title"
      onClose={onClose}
      header={
        <div className="min-w-0">
          <h2 id="fund-campaign-title" className="truncate text-base font-semibold">{c?.title ?? "Campaign"}</h2>
          {c && <p className="text-xs text-muted-foreground"><StatusPill status={c.status} map={CAMPAIGN_TONE} label={label(c.status)} /></p>}
        </div>
      }
    >
      {error ? <ErrorState message={error} onRetry={() => void load()} /> : !c || !d ? <Loading label="Loading campaign…" /> : (
        <div className="space-y-6">
          <ProgressBar total={c.progress.total_minor} goal={c.goal_minor} currency={c.currency} pct={c.progress.pct} />
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-xs text-muted-foreground">Raised from gifts</dt><dd className="tabular-nums">{fmtMoney(c.progress.raised_minor, c.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Matched</dt><dd className="tabular-nums">{fmtMoney(c.progress.matched_minor, c.currency)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Donors</dt><dd>{c.progress.donors}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Gifts</dt><dd>{c.progress.gifts}</dd></div>
          </dl>

          <section aria-labelledby="fund-matches" className="space-y-2">
            <h3 id="fund-matches" className="text-sm font-semibold">Matching sponsors</h3>
            {d.matches.length === 0 ? <p className="text-sm text-muted-foreground">No sponsors yet. A sponsor matches each gift at a ratio until their cap is used.</p> : (
              <ul className="divide-y divide-border rounded-md border border-border">
                {d.matches.map((m) => (
                  <li key={m.id} className="space-y-1 p-3 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{m.sponsor_name}</span>
                      <StatusPill status={m.status} map={{ active: "success", exhausted: "neutral", paused: "warning", ended: "neutral" }} label={label(m.status)} />
                    </div>
                    <p className="text-xs text-muted-foreground">{m.ratio_bp / 10000}:1 up to {fmtMoney(m.cap_minor, m.currency)} · {fmtMoney(m.matched_minor, m.currency)} used</p>
                    <ProgressBar compact total={m.matched_minor} goal={m.cap_minor} currency={m.currency} pct={m.cap_minor > 0 ? Math.floor((m.matched_minor * 100) / m.cap_minor) : null} />
                    <div className="flex gap-2 pt-1">
                      {m.status === "active" && <Button variant="outline" size="sm" touch onClick={() => void matchStatus(m, "paused")}>Pause</Button>}
                      {m.status === "paused" && <Button variant="outline" size="sm" touch onClick={() => void matchStatus(m, "active")}>Resume</Button>}
                      {m.status !== "ended" && <Button variant="outline" size="sm" touch onClick={() => void matchStatus(m, "ended")}>End</Button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={addMatch} className="grid gap-2 sm:grid-cols-[1fr_6rem_8rem_auto] sm:items-end">
              <Field label="Sponsor"><Input value={sponsor} onChange={(e) => setSponsor(e.target.value)} maxLength={160} /></Field>
              <Field label="Ratio"><Input inputMode="decimal" value={ratio} onChange={(e) => setRatio(e.target.value)} /></Field>
              <Field label="Cap"><Input inputMode="decimal" value={cap} onChange={(e) => setCap(e.target.value)} /></Field>
              <Button type="submit" touch disabled={busy === "match" || !sponsor.trim() || minorOf(cap, c.currency) <= 0}>{busy === "match" && spinner} Add</Button>
            </form>
          </section>

          {c.allow_peer_pages && (
            <section aria-labelledby="fund-pages" className="space-y-2">
              <h3 id="fund-pages" className="text-sm font-semibold">Supporter pages</h3>
              {d.pages.length === 0 ? <p className="text-sm text-muted-foreground">No supporter pages yet. Supporters can start one from the giving page.</p> : (
                <ol className="divide-y divide-border rounded-md border border-border">
                  {d.pages.map((p, i) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 p-3 text-sm">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{i + 1}. {p.title}</p>
                        <p className="truncate text-xs text-muted-foreground">{p.owner_name} · {fmtMoney(p.progress.raised_minor, c.currency)} of {fmtMoney(p.goal_minor, c.currency)} · {label(p.status)}</p>
                      </div>
                      {p.status === "active" && <Button variant="outline" size="sm" touch onClick={() => void pageStatus(p, "hidden")}>Hide</Button>}
                      {p.status === "hidden" && <Button variant="outline" size="sm" touch onClick={() => void pageStatus(p, "active")}>Show</Button>}
                    </li>
                  ))}
                </ol>
              )}
            </section>
          )}

          <section aria-labelledby="fund-appeal" className="space-y-2">
            <h3 id="fund-appeal" className="text-sm font-semibold">Draft an appeal with AI</h3>
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <Field label="Audience">
                <Select value={audience} onChange={(e) => setAudience(e.target.value)}>
                  <option value="all">All supporters</option><option value="lapsed">Lapsed donors</option><option value="major">Major donors</option><option value="recurring">Monthly donors</option><option value="new">New donors</option>
                </Select>
              </Field>
              <Field label="Format">
                <Select value={channel} onChange={(e) => setChannel(e.target.value)}>
                  <option value="email">Email</option><option value="sms">SMS</option><option value="social">Social post</option>
                </Select>
              </Field>
              <Button type="button" variant="outline" touch onClick={() => void appeal()} disabled={busy === "appeal"}>{busy === "appeal" ? spinner : <Sparkles className="h-4 w-4" aria-hidden />} Draft</Button>
            </div>
            {draft && (
              <div className="space-y-2 rounded-md border border-border bg-secondary/30 p-3 text-sm" aria-live="polite">
                {draft.subject && <p className="font-medium">{draft.subject}</p>}
                <p className="whitespace-pre-wrap">{draft.body}</p>
                <p className="text-xs text-muted-foreground">Draft only. Send it from Marketing so consent and unsubscribe rules apply.</p>
              </div>
            )}
          </section>
        </div>
      )}
    </Drawer>
  );
}
