"use client";

import { useCallback, useEffect, useState } from "react";
import { CalendarDays, Loader2, Users } from "lucide-react";
import { useLocale, useT } from "@/components/i18n/provider";
import { fmtMinorMoney } from "@/lib/money/minor";
import { priceWithTax, type PublicTax } from "@/lib/money/public-tax.shared";
import { ACCESS_TEXT, accessLine, memberSeatQuestion, type PublicAccessInfo } from "./access-text";

interface PublicSession {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  instructor: string | null;
  room: string | null;
  capacity: number;
  seatsLeft: number;
  waitlist: number;
  priceMinor: number | null;
  tax?: PublicTax | null;
  currency: string | null;
  /** What a membership means for this class; null for an open class. */
  access: PublicAccessInfo | null;
  /** Set when a place is paid online at booking. */
  online?: OnlinePay | null;
}

interface OnlinePay {
  amountMinor: number;
  totalMinor: number;
  currency: string;
  refundable: boolean;
  cutoffHours: number;
  holdMinutes: number;
  /** A membership or prepaid session may cover it instead. */
  account: boolean;
}

interface PayInfo {
  url: string;
}

interface Offer {
  name: string;
  className: string;
  startsAt: string;
  timezone: string;
  expiresAt: string | null;
}

const PAY_LINK = "mt-3 flex min-h-11 w-fit items-center rounded-md bg-primary px-4 font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

type Result = { tone: "ok" | "error"; text: string; payUrl?: string };

function fmtWhen(iso: string, tz?: string): string {
  // The zone is named: the list shows the visitor's own time, an email or confirm link the business's.
  return new Intl.DateTimeFormat(undefined, { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso));
}

function fmtPrice(minor: number | null, currency: string | null): string | null {
  if (!minor || !currency) return null;
  return fmtMinorMoney(minor, currency);
}

export function ClassesClient({ org, claimToken, confirmToken }: { org: string; claimToken: string | null; confirmToken: string | null }) {
  const t = useT();
  const locale = useLocale();
  const [sessions, setSessions] = useState<PublicSession[] | null>(null);
  const [orgName, setOrgName] = useState("");
  const [error, setError] = useState(false);
  const [picked, setPicked] = useState<PublicSession | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  const load = useCallback(async () => {
    setError(false);
    try {
      const res = await fetch(`/api/book/${encodeURIComponent(org)}/classes`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { org: { name: string }; sessions: PublicSession[] };
      setOrgName(data.org.name);
      setSessions(data.sessions);
    } catch {
      setError(true);
    }
  }, [org]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-8">
      <header className="mb-6">
        <p className="text-sm text-muted-foreground">{orgName}</p>
        <h1 className="text-2xl font-semibold">{t("public.classes.title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("public.classes.subtitle")}</p>
      </header>

      {claimToken && <ClaimCard org={org} token={claimToken} onClaimed={() => void load()} />}
      {confirmToken && <ConfirmCard org={org} token={confirmToken} onConfirmed={() => void load()} />}

      {result && (
        <div role="status" className={`mb-4 rounded-lg border p-3 text-sm ${result.tone === "ok" ? "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200" : "border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200"}`}>
          {result.text}
          {result.payUrl && (
            <a className="ms-2 whitespace-nowrap font-medium underline" href={result.payUrl}>
              {t("public.classes.payButton")}
            </a>
          )}
        </div>
      )}

      {error ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-300">
          {t("public.classes.loadFailed")}
        </p>
      ) : !sessions ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
          {t("public.classes.loading")}
        </p>
      ) : sessions.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">{t("public.classes.empty")}</p>
      ) : (
        <ul className="space-y-3">
          {sessions.map((s) => {
            const full = s.seatsLeft <= 0;
            const base = fmtPrice(s.priceMinor, s.currency);
            const taxed = fmtPrice(priceWithTax(s.priceMinor, s.tax), s.currency);
            const price = base && taxed ? `${base} (${t("public.common.withTax", { total: taxed })})` : base;
            return (
              <li key={s.id} className="rounded-lg border border-border p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="font-medium">{s.name}</h2>
                    <p className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
                      <CalendarDays className="h-4 w-4" aria-hidden />
                      {fmtWhen(s.startsAt)}
                      {s.instructor ? ` · ${t("public.classes.with", { name: s.instructor })}` : ""}
                    </p>
                    <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                      <Users className="h-3.5 w-3.5" aria-hidden />
                      {full ? t("public.classes.full") : t("public.classes.seatsLeft", { count: s.seatsLeft })}
                      {s.waitlist > 0 ? ` · ${t("public.classes.waitlistCount", { count: s.waitlist })}` : ""}
                      {price ? ` · ${price}` : ""}
                    </p>
                    {accessLine(s.access, locale) && <p className="mt-0.5 text-xs font-medium text-primary">{accessLine(s.access, locale)}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setResult(null);
                      setPicked(s);
                    }}
                    className="min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {full ? t("public.classes.joinWaitlist") : t("public.classes.book")}
                  </button>
                </div>
                {picked?.id === s.id && (
                  <SeatForm
                    org={org}
                    session={s}
                    onCancel={() => setPicked(null)}
                    onDone={(r) => {
                      setPicked(null);
                      setResult(r);
                      void load();
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

function SeatForm({ org, session, onCancel, onDone }: { org: string; session: PublicSession; onCancel: () => void; onDone: (r: Result) => void }) {
  const t = useT();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [marketing, setMarketing] = useState(false);
  const [busy, setBusy] = useState(false);
  const full = session.seatsLeft <= 0;
  const base = `seat-${session.id}`;

  const online = full ? null : session.online ?? null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // Which button was pressed: pay now, or use what the account already holds.
    const useAccount = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "account";
    setBusy(true);
    try {
      const res = await fetch(`/api/book/${encodeURIComponent(org)}/classes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ session_id: session.id, name, email, phone: phone || null, waitlist: true, consent: { marketing }, ...(useAccount ? { use_account: true } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; seat?: { status: string }; confirm?: { sent: boolean }; waitlist?: { status: string }; payment?: PayInfo };
      if (res.status === 201 && data.payment) {
        onDone({ tone: "ok", text: t("public.classes.toPayment"), payUrl: data.payment.url });
        window.location.assign(data.payment.url);
      } else if (res.status === 201 && data.seat) {
        // The cancel link is in the confirmation email: the form cannot know the address is this visitor's.
        onDone({ tone: "ok", text: t("public.classes.booked") });
      } else if (res.status === 202 && data.waitlist) {
        onDone({ tone: "ok", text: t("public.classes.onWaitlist") });
      } else if (res.status === 202 && data.confirm) {
        onDone({ tone: "ok", text: t("public.classes.checkEmail") });
      } else {
        onDone({ tone: "error", text: t("public.classes.failed") });
      }
    } catch {
      onDone({ tone: "error", text: t("public.classes.failed") });
    } finally {
      setBusy(false);
    }
  }

  const input = "mt-1 block min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm sm:min-h-9";
  return (
    <form onSubmit={(e) => void submit(e)} className="mt-4 grid gap-3 sm:grid-cols-2">
      <div>
        <label htmlFor={`${base}-name`} className="text-xs font-medium">
          {t("public.classes.name")}
        </label>
        <input id={`${base}-name`} className={input} value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} autoComplete="name" />
      </div>
      <div>
        <label htmlFor={`${base}-email`} className="text-xs font-medium">
          {t("public.classes.email")}
        </label>
        <input id={`${base}-email`} type="email" className={input} value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} autoComplete="email" />
      </div>
      <div>
        <label htmlFor={`${base}-phone`} className="text-xs font-medium">
          {t("public.classes.phone")}
        </label>
        <input id={`${base}-phone`} type="tel" className={input} value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} autoComplete="tel" />
      </div>
      <label className="flex items-center gap-2 self-end text-sm">
        <input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} className="h-4 w-4" />
        {t("public.classes.marketing")}
      </label>
      {online && (
        <div className="space-y-1 rounded-md border border-border bg-secondary/40 p-3 text-sm sm:col-span-2">
          <p className="font-medium">{t("public.classes.payNow", { amount: fmtMinorMoney(online.amountMinor, online.currency) })}</p>
          {online.totalMinor > online.amountMinor && <p>{t("public.classes.payRest", { amount: fmtMinorMoney(online.totalMinor - online.amountMinor, online.currency) })}</p>}
          <p className="text-muted-foreground">
            {!online.refundable ? t("public.classes.noRefund") : online.cutoffHours > 0 ? t("public.classes.refundUntil", { hours: online.cutoffHours }) : t("public.classes.refundAny")}
          </p>
          <p className="text-muted-foreground">{t("public.classes.heldFor", { minutes: online.holdMinutes })}</p>
        </div>
      )}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="submit" disabled={busy} className="min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60">
          {busy ? (
            <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
          ) : full ? (
            t("public.classes.joinWaitlist")
          ) : online ? (
            t("public.classes.bookAndPay", { amount: fmtMinorMoney(online.amountMinor, online.currency) })
          ) : (
            t("public.classes.confirm")
          )}
        </button>
        {online?.account && (
          <button type="submit" value="account" disabled={busy} className="min-h-11 rounded-md border border-border px-4 text-sm">
            {t("public.classes.useAccount")}
          </button>
        )}
        <button type="button" onClick={onCancel} className="min-h-11 rounded-md border border-border px-4 text-sm">
          {t("public.classes.cancel")}
        </button>
      </div>
    </form>
  );
}

function ClaimCard({ org, token, onClaimed }: { org: string; token: string; onClaimed: () => void }) {
  const t = useT();
  const locale = useLocale();
  const [offer, setOffer] = useState<Offer | null>(null);
  const [state, setState] = useState<"loading" | "open" | "expired" | "invalid" | "claimed" | "notMember" | "error">("loading");
  const [busy, setBusy] = useState(false);
  const [payUrl, setPayUrl] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/book/${encodeURIComponent(org)}/classes/claim?token=${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (res) => {
        if (res.status === 410) return setState("expired");
        if (!res.ok) return setState("invalid");
        setOffer(((await res.json()) as { offer: Offer }).offer);
        setState("open");
      })
      .catch(() => setState("error"));
  }, [org, token]);

  async function claim() {
    setBusy(true);
    try {
      const res = await fetch(`/api/book/${encodeURIComponent(org)}/classes/claim`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      if (res.status === 201) {
        const made = (await res.json().catch(() => ({}))) as { payment?: PayInfo };
        setPayUrl(made.payment?.url ?? null);
        setState("claimed");
        if (made.payment) window.location.assign(made.payment.url);
        onClaimed();
      } else {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setState(data.error === "members_only" ? "notMember" : res.status === 410 ? "expired" : res.status === 404 ? "invalid" : "error");
      }
    } catch {
      setState("error");
    } finally {
      setBusy(false);
    }
  }

  if (state === "loading") return null;
  return (
    <section aria-labelledby="claim-h" className="mb-6 rounded-lg border border-primary/40 bg-primary/5 p-4">
      <h2 id="claim-h" className="font-semibold">
        {t("public.classes.offerTitle")}
      </h2>
      {state === "open" && offer && (
        <>
          <p className="mt-1 text-sm">{t("public.classes.offerBody", { name: offer.name, className: offer.className, when: fmtWhen(offer.startsAt, offer.timezone), until: offer.expiresAt ? fmtWhen(offer.expiresAt, offer.timezone) : "" })}</p>
          <button type="button" onClick={() => void claim()} disabled={busy} className="mt-3 min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-60">
            {t("public.classes.claim")}
          </button>
        </>
      )}
      {state === "claimed" && (
        <p role="status" className="mt-1 text-sm">
          {payUrl ? t("public.classes.heldPay") : t("public.classes.claimed")}
          {payUrl && (
            <a className={PAY_LINK} href={payUrl}>
              {t("public.classes.payButton")}
            </a>
          )}
        </p>
      )}
      {state === "notMember" && <p role="status" className="mt-1 text-sm">{(ACCESS_TEXT[locale] ?? ACCESS_TEXT.en).notMember}</p>}
      {state === "expired" && <p role="status" className="mt-1 text-sm">{t("public.classes.offerExpired")}</p>}
      {(state === "invalid" || state === "error") && <p role="status" className="mt-1 text-sm">{state === "invalid" ? t("public.classes.offerInvalid") : t("public.classes.failed")}</p>}
    </section>
  );
}

interface Confirmation {
  kind: "seat" | "credit";
  name: string;
  className: string;
  startsAt: string;
  timezone: string;
  access?: PublicAccessInfo["mode"];
  online?: boolean;
}

type ConfirmState = "loading" | "open" | "pay" | "seat" | "seatCredit" | "credit" | "member" | "noCredit" | "notMember" | "full" | "duplicate" | "expired" | "invalid" | "error";

/** The link from a booking email: shows what it does and only acts on a press, so link scanners do nothing. */
function ConfirmCard({ org, token, onConfirmed }: { org: string; token: string; onConfirmed: () => void }) {
  const t = useT();
  const locale = useLocale();
  const [view, setView] = useState<Confirmation | null>(null);
  const [state, setState] = useState<ConfirmState>("loading");
  const [cancelPath, setCancelPath] = useState<string | null>(null);
  const [payUrl, setPayUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/api/book/${encodeURIComponent(org)}/classes/confirm`;

  useEffect(() => {
    fetch(`${base}?token=${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async (res) => {
        if (res.status === 410) return setState("expired");
        if (!res.ok) return setState("invalid");
        setView(((await res.json()) as { confirmation: Confirmation }).confirmation);
        setState("open");
      })
      .catch(() => setState("error"));
  }, [base, token]);

  async function confirm() {
    setBusy(true);
    try {
      const res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; seat?: { usedCredit: boolean }; credit?: { applied: boolean }; member?: { covered: boolean }; cancelPath?: string; payment?: PayInfo };
      if (res.ok && data.payment) {
        setCancelPath(data.cancelPath ?? null);
        setPayUrl(data.payment.url);
        setState("pay");
        onConfirmed();
      } else if (res.ok) {
        setCancelPath(data.cancelPath ?? null);
        setState(data.member ? "member" : data.credit ? "credit" : data.seat?.usedCredit ? "seatCredit" : "seat");
        onConfirmed();
      } else if (data.error === "members_only") setState("notMember");
      else if (data.error === "payment_required") setState("noCredit");
      else if (data.error === "full") setState("full");
      else if (data.error === "already_booked") setState("duplicate");
      else setState(res.status === 410 ? "expired" : res.status === 404 ? "invalid" : "error");
    } catch {
      setState("error");
    } finally {
      setBusy(false);
    }
  }

  if (state === "loading") return null;
  const message: Partial<Record<ConfirmState, string>> = {
    pay: t("public.classes.heldPay"),
    seat: t("public.classes.confirmed"),
    seatCredit: `${t("public.classes.confirmed")} ${t("public.classes.usedCredit")}`,
    credit: t("public.classes.usedCredit"),
    member: (ACCESS_TEXT[locale] ?? ACCESS_TEXT.en).covered,
    noCredit: t("public.classes.noCredit"),
    notMember: (ACCESS_TEXT[locale] ?? ACCESS_TEXT.en).notMember,
    full: t("public.classes.confirmFull"),
    duplicate: t("public.classes.alreadyBooked"),
    expired: t("public.classes.confirmExpired"),
    invalid: t("public.classes.offerInvalid"),
    error: t("public.classes.failed"),
  };
  const when = view ? fmtWhen(view.startsAt, view.timezone) : "";
  return (
    <section aria-labelledby="confirm-h" className="mb-6 rounded-lg border border-primary/40 bg-primary/5 p-4">
      <h2 id="confirm-h" className="font-semibold">
        {t("public.classes.confirmTitle")}
      </h2>
      {view && (state === "open" || state === "noCredit" || state === "notMember" || state === "full") && (
        <p className="mt-1 text-sm">
          {view.kind === "seat"
            ? view.online
              ? t("public.classes.confirmSeatPayBody", { name: view.name, className: view.className, when })
              : memberSeatQuestion(view.access, locale, { name: view.name, className: view.className, when }) ?? t("public.classes.confirmSeatBody", { name: view.name, className: view.className, when })
            : t("public.classes.confirmCreditBody", { name: view.name, className: view.className, when })}
        </p>
      )}
      {message[state] && (
        <p role="status" className="mt-1 text-sm">
          {message[state]}
          {state === "pay" && payUrl && (
            <a className={PAY_LINK} href={payUrl}>
              {t("public.classes.payButton")}
            </a>
          )}
          {state === "noCredit" && (
            <a className="ms-2 underline" href={`/shop/${encodeURIComponent(org)}`}>
              {t("public.classes.buyPack")}
            </a>
          )}
          {cancelPath && (
            <a className="mt-2 block underline" href={cancelPath}>
              {t("public.classes.manageLink")}
            </a>
          )}
        </p>
      )}
      {(state === "open" || state === "error") && view && (
        <button type="button" onClick={() => void confirm()} disabled={busy} className="mt-3 min-h-11 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
          {t(view.kind === "seat" ? "public.classes.confirmSeat" : "public.classes.confirmCredit")}
        </button>
      )}
    </section>
  );
}
