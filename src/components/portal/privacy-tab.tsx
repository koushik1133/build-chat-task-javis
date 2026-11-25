"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, Fingerprint, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Loading } from "@/components/ui/feedback";
import { Pill, type Tone } from "@/components/ui/pill";
import { useT, useTn } from "@/components/i18n/provider";
import { cn } from "@/lib/utils";
import { rich, useApiErrorText, usePortalFormat, useStatusLabel, useTOr } from "./portal-ui";

/** Client-portal "Privacy" tab: consent toggles, download my data, request deletion — via /api/p/portal/[token]/privacy. */

type Consent = { purpose: string; label: string; granted: boolean; at: string | null };
type Req = { id: string; kind: string; status: string; requested_at: string; due_at: string; completed_at: string | null };
type Data = {
  consents: Consent[];
  requests: Req[];
  notice_path: string | null;
  grievance: { name: string | null; email: string | null; response_days: number };
  auto_fulfil_access: boolean;
};

const STATUS_TONE: Record<string, Tone> = { received: "info", verifying: "info", in_progress: "warning", completed: "success", rejected: "danger" };
const spinner = <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />;

class PrivacyApiError extends Error {}

function downloadJson(name: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function PrivacyTab({ token }: { token: string }) {
  const t = useT();
  const tn = useTn();
  const tOr = useTOr();
  const f = usePortalFormat();
  const statusLabel = useStatusLabel();
  const apiError = useApiErrorText();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmErasure, setConfirmErasure] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/p/portal/${token}/privacy`, { cache: "no-store" });
      if (!res.ok) throw new Error("load_failed");
      setData(await res.json());
    } catch {
      setError(t("public.portal.privacy.loadFailed"));
    }
  }, [token, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Success notices clear themselves; errors stay until dismissed.
  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 8000);
    return () => window.clearTimeout(id);
  }, [notice]);

  const purposeLabel = (c: Consent) => tOr(`public.portal.privacy.purpose.${c.purpose}`, c.label);

  async function post(body: Record<string, unknown>, fallback: string) {
    const res = await fetch(`/api/p/portal/${token}/privacy`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new PrivacyApiError(res.status === 409 ? t("public.portal.privacy.alreadyOpen") : apiError(res.status, json, fallback));
    return json as { request?: Req; export?: unknown };
  }

  async function toggle(c: Consent) {
    setBusy(c.purpose);
    setNotice(null);
    setError(null);
    try {
      await post({ action: "consent", purpose: c.purpose, granted: !c.granted }, t("public.portal.privacy.updateFailed"));
      setNotice(t(!c.granted ? "public.portal.privacy.nowAllow" : "public.portal.privacy.withdrew", { purpose: purposeLabel(c) }));
      await load();
    } catch (err) {
      setError(err instanceof PrivacyApiError ? err.message : t("public.portal.privacy.updateFailed"));
    } finally {
      setBusy(null);
    }
  }

  async function request(kind: "access" | "erasure") {
    setBusy(kind);
    setNotice(null);
    setError(null);
    try {
      const out = await post({ action: "request", kind }, t("public.portal.privacy.requestFailed"));
      if (out.export) {
        downloadJson("my-data.json", out.export);
        setNotice(t("public.portal.privacy.exported"));
      } else {
        setNotice(t(kind === "access" ? "public.portal.privacy.accessReceived" : "public.portal.privacy.erasureReceived"));
      }
      setConfirmErasure(false);
      await load();
    } catch (err) {
      setError(err instanceof PrivacyApiError ? err.message : t("public.portal.privacy.requestFailed"));
    } finally {
      setBusy(null);
    }
  }

  if (error && !data) return <Banner tone="error">{error}</Banner>;
  if (!data) return <Loading label={t("public.portal.privacy.loading")} />;

  const openAccess = data.requests.some((r) => r.kind === "access" && !["completed", "rejected"].includes(r.status));
  const openErasure = data.requests.some((r) => r.kind === "erasure" && !["completed", "rejected"].includes(r.status));
  const { grievance } = data;
  const email = grievance.email ? <a className="underline" href={`mailto:${grievance.email}`}><bdi>{grievance.email}</bdi></a> : null;
  const officer = grievance.name ?? t("public.portal.privacy.grievanceOfficer");

  return (
    <div className="space-y-5">
      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {notice && <Banner tone="success" onDismiss={() => setNotice(null)}>{notice}</Banner>}

      <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
        <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold">
          <Fingerprint className="h-4 w-4 text-primary" aria-hidden /> {t("public.portal.privacy.consentTitle")}
        </h2>
        <p className="mb-3 text-xs text-muted-foreground">{t("public.portal.privacy.consentIntro")}</p>
        <ul className="divide-y divide-border/60">
          {data.consents.map((c) => {
            const label = purposeLabel(c);
            return (
              <li key={c.purpose} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                <div className="min-w-0">
                  <div className="font-medium">{label}</div>
                  <div className="text-xs text-muted-foreground">
                    {c.at ? t(c.granted ? "public.portal.privacy.granted" : "public.portal.privacy.withdrawn", { when: f.relative(c.at) }) : t("public.portal.privacy.noChoice")}
                  </div>
                </div>
                {/* The visual track stays 28x48; the button itself is padded to a 44px tap target on phones. */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={c.granted}
                  aria-label={t(c.granted ? "public.portal.privacy.switchAllowed" : "public.portal.privacy.switchNotAllowed", { purpose: label })}
                  disabled={busy === c.purpose}
                  onClick={() => toggle(c)}
                  className="-my-1 flex min-h-11 shrink-0 touch-manipulation items-center rounded-full px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 sm:min-h-0"
                >
                  <span className={cn("relative inline-flex h-7 w-12 items-center rounded-full transition-colors motion-reduce:transition-none", c.granted ? "bg-primary" : "bg-secondary")}>
                    <span className={cn("inline-block h-5 w-5 transform rounded-full bg-background shadow transition-transform motion-reduce:transition-none", c.granted ? "translate-x-6 rtl:-translate-x-6" : "translate-x-1 rtl:-translate-x-1")} />
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
        <h2 className="mb-3 text-sm font-semibold">{t("public.portal.privacy.dataTitle")}</h2>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button variant="outline" touch disabled={busy === "access" || openAccess} onClick={() => request("access")}>
            {busy === "access" ? spinner : <Download className="h-4 w-4" aria-hidden />} {t("public.portal.privacy.download")}
          </Button>
          <Button variant="outline" touch disabled={busy === "erasure" || openErasure} onClick={() => setConfirmErasure(true)}>
            <Trash2 className="h-4 w-4" aria-hidden /> {t("public.portal.privacy.requestDeletion")}
          </Button>
        </div>
        {(openAccess || openErasure) && <p role="status" className="mt-2 text-xs text-muted-foreground">{t("public.portal.privacy.inProgress")}</p>}
        {data.requests.length > 0 && (
          <ul className="mt-4 divide-y divide-border/60">
            {data.requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm">
                <div className="min-w-0">
                  <div className="font-medium">{tOr(`public.portal.privacy.request.${r.kind}`, t("public.portal.privacy.request.generic"))}</div>
                  <div className="text-xs text-muted-foreground">
                    {t("public.portal.privacy.submitted", { when: f.relative(r.requested_at) })} · {t("public.portal.privacy.dueBy", { date: f.dateOnly(r.due_at) })}
                  </div>
                </div>
                <Pill tone={STATUS_TONE[r.status] ?? "neutral"}>{statusLabel(r.status)}</Pill>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-border bg-card p-4 text-sm sm:p-5">
        <h2 className="mb-2 text-sm font-semibold">{t("public.portal.privacy.questionsTitle")}</h2>
        <p className="text-muted-foreground [overflow-wrap:anywhere]">
          {grievance.name || grievance.email ? (
            <>
              {email
                ? rich(t("public.portal.privacy.contactAt", { name: officer }), { email })
                : t("public.portal.privacy.contact", { name: officer })}{" "}
            </>
          ) : null}
          {tn("public.portal.privacy.answeredWithin", grievance.response_days, { count: f.number(grievance.response_days) })}
          {data.notice_path && (
            <>
              {" "}
              {rich(t("public.portal.privacy.readNotice"), { link: <a className="underline" href={data.notice_path}>{t("public.portal.privacy.noticeLink")}</a> })}
            </>
          )}
        </p>
      </section>

      {confirmErasure && (
        <Dialog
          title={t("public.portal.privacy.erasureTitle")}
          description={t("public.portal.privacy.erasureBody")}
          onClose={() => busy !== "erasure" && setConfirmErasure(false)}
          size="sm"
        >
          <DialogFooter>
            <Button type="button" variant="outline" touch disabled={busy === "erasure"} onClick={() => setConfirmErasure(false)}>
              {t("public.portal.privacy.cancel")}
            </Button>
            <Button type="button" variant="destructive" touch disabled={busy === "erasure"} onClick={() => request("erasure")}>
              {busy === "erasure" && spinner} {t("public.portal.privacy.requestDeletion")}
            </Button>
          </DialogFooter>
        </Dialog>
      )}
    </div>
  );
}
