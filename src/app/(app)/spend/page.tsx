"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Camera, ChevronRight, Loader2, Plus, Receipt, Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading, SkeletonList } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Pill, StatusPill } from "@/components/ui/pill";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { PageContainer } from "@/components/page-container";
import { api } from "@/components/finance/shared";
import { ClaimDrawer } from "@/components/spend/claim-drawer";
import { FinancePanel } from "@/components/spend/finance";
import { ItemForm, type ItemFormConfig } from "@/components/spend/item-form";
import { CLAIM_LABEL, CLAIM_TONE, STAGE_LABEL, postForm } from "@/components/spend/shared";
import { fmtDate } from "@/lib/money/format";
import { fmtMinorMoney as fmtMoney } from "@/lib/money/minor";
import { cn } from "@/lib/utils";
import { MILEAGE_CATEGORY, PER_DIEM_CATEGORY, RECEIPT_ACCEPT } from "@/lib/spend/types.shared";
import type { ClaimDTO, ItemInput, PolicyDTO, ReceiptSuggestion } from "@/lib/spend/types";

type Tab = "mine" | "approvals" | "finance";
type Me = { user_id: string; staff_id: string | null; staff_name: string | null; finance: boolean };

export default function SpendPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Expenses"><Loading label="Loading expenses…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function useFormConfig(): ItemFormConfig | null {
  const [config, setConfig] = useState<ItemFormConfig | null>(null);
  useEffect(() => {
    let alive = true;
    void (async () => {
      const [p, projects] = await Promise.all([
        api<{ policy: PolicyDTO }>("/api/spend/policy").catch(() => null),
        api<{ projects: Array<{ id: string; name: string }> }>("/api/projects?limit=100").catch(() => null),
      ]);
      if (!alive || !p) return;
      const c = p.policy.config;
      setConfig({
        currency: c.currency,
        categories: c.categories.filter((x) => x.key !== MILEAGE_CATEGORY && x.key !== PER_DIEM_CATEGORY).map((x) => ({ key: x.key, label: x.label })),
        vehicles: Object.keys(c.mileage.rates),
        mileageUnit: c.mileage.unit,
        projects: projects?.projects?.map((x) => ({ id: x.id, name: x.name })) ?? null,
      });
    })();
    return () => {
      alive = false;
    };
  }, []);
  return config;
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = raw === "approvals" || raw === "finance" ? raw : "mine";
  const setTab = (t: Tab) => router.replace(t === "mine" ? "/spend" : `/spend?tab=${t}`);
  const [me, setMe] = useState<Me | null>(null);
  const [openClaim, setOpenClaim] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const config = useFormConfig();
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    // Who am I (finance rights decide whether the Finance tab exists).
    void api<{ me: Me }>("/api/spend/claims?view=mine&limit=1")
      .then((r) => setMe(r.me))
      .catch(() => undefined);
  }, []);

  const tabs = [
    { id: "mine" as const, label: "My claims" },
    { id: "approvals" as const, label: "Approvals" },
    ...(me?.finance ? [{ id: "finance" as const, label: "Finance" }] : []),
  ];

  return (
    <PageContainer wide title="Expenses" description="Snap receipts, log mileage and per diem, route claims for approval and pay them back." icon={<Wallet className="h-5 w-5" aria-hidden />}>
      <Tabs id="spend-tabs" label="Expenses" value={tab} onChange={setTab} className="mb-4 w-fit" tabs={tabs} />
      <TabPanel id="spend-tabs" value="mine" className={cn(tab !== "mine" && "hidden")}>
        {tab === "mine" && <MyClaims config={config} onMe={setMe} onOpen={setOpenClaim} version={version} />}
      </TabPanel>
      <TabPanel id="spend-tabs" value="approvals" className={cn(tab !== "approvals" && "hidden")}>
        {tab === "approvals" && <ApprovalsQueue onMe={setMe} onOpen={setOpenClaim} version={version} />}
      </TabPanel>
      {me?.finance && (
        <TabPanel id="spend-tabs" value="finance" className={cn(tab !== "finance" && "hidden")}>
          {tab === "finance" && <FinancePanel onOpen={setOpenClaim} version={version} onChanged={bump} />}
        </TabPanel>
      )}
      {openClaim && config && <ClaimDrawer claimId={openClaim} config={config} onClose={() => setOpenClaim(null)} onChanged={bump} />}
    </PageContainer>
  );
}

function ClaimList({ claims, onOpen, showStaff }: { claims: ClaimDTO[]; onOpen: (id: string) => void; showStaff?: boolean }) {
  return (
    <ul className="space-y-2">
      {claims.map((c) => (
        <li key={c.id}>
          <button type="button" onClick={() => onOpen(c.id)} className="flex w-full items-center gap-3 rounded-xl border border-border bg-card p-4 text-start transition-colors hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold">{c.title}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {showStaff && c.staff_name ? `${c.staff_name} · ` : ""}
                {c.item_count} item{c.item_count === 1 ? "" : "s"} · {c.submitted_at ? `submitted ${fmtDate(c.submitted_at)}` : `created ${fmtDate(c.created_at)}`}
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1">
                <StatusPill status={c.status} map={CLAIM_TONE} label={CLAIM_LABEL[c.status]} />
                {c.approval_stage && <Pill tone="info">{STAGE_LABEL[c.approval_stage] ?? c.approval_stage}</Pill>}
                {c.flag_count > 0 && <Pill tone="warning">{c.flag_count} flagged</Pill>}
              </div>
            </div>
            <span className="shrink-0 text-end">
              <span className="block text-sm font-semibold tabular-nums">{fmtMoney(c.total_minor, c.currency)}</span>
              {c.status !== "draft" && c.reimbursable_minor !== c.total_minor && <span className="block text-xs text-muted-foreground tabular-nums">{fmtMoney(c.reimbursable_minor, c.currency)} to repay</span>}
            </span>
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground rtl:rotate-180" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}

function MyClaims({ config, onMe, onOpen, version }: { config: ItemFormConfig | null; onMe: (m: Me) => void; onOpen: (id: string) => void; version: number }) {
  const [claims, setClaims] = useState<ClaimDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [capture, setCapture] = useState<{ claimId: string; attachmentId: string; suggestion: ReceiptSuggestion } | null>(null);
  const [uploading, setUploading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ claims: ClaimDTO[]; me: Me }>("/api/spend/claims?view=mine&limit=100");
      setClaims(r.claims);
      onMe(r.me);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load your claims");
    }
  }, [onMe]);
  useEffect(() => {
    void load();
  }, [load, version]);

  async function snap(file: File | undefined) {
    if (!file) return;
    setUploading(true);
    setNotice(null);
    try {
      const fd = new FormData();
      fd.set("file", file);
      const r = await postForm<{ claim_id: string; attachment: { id: string }; suggestion: ReceiptSuggestion }>("/api/spend/receipts", fd);
      setCapture({ claimId: r.claim_id, attachmentId: r.attachment.id, suggestion: r.suggestion });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function saveCaptured(item: ItemInput) {
    if (!capture) return;
    await api(`/api/spend/claims/${capture.claimId}/items`, { method: "POST", body: JSON.stringify(item) });
    setCapture(null);
    setNotice("Receipt added to your draft claim.");
    await load();
  }

  async function createClaim(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    try {
      const r = await api<{ claim: ClaimDTO }>("/api/spend/claims", { method: "POST", body: JSON.stringify({ title: title.trim() }) });
      setCreating(false);
      setTitle("");
      await load();
      onOpen(r.claim.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the claim");
    }
  }

  return (
    <div className="space-y-4">
      <section aria-label="Quick capture" className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">Got a receipt?</p>
          <p className="text-xs text-muted-foreground">Take a photo or pick a PDF. It lands in your open draft and you confirm the details.</p>
        </div>
        <input ref={fileRef} type="file" accept={RECEIPT_ACCEPT} capture="environment" className="sr-only" aria-label="Receipt photo or PDF" onChange={(e) => void snap(e.target.files?.[0])} />
        <div className="flex gap-2">
          <Button type="button" touch className="flex-1 sm:flex-none" disabled={uploading || !config} onClick={() => fileRef.current?.click()}>
            {uploading ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Camera className="h-4 w-4" aria-hidden />} Snap receipt
          </Button>
          <Button type="button" variant="outline" touch onClick={() => setCreating(true)}>
            <Plus className="h-4 w-4" aria-hidden /> New claim
          </Button>
        </div>
      </section>
      {notice && (
        <Banner tone="success" onDismiss={() => setNotice(null)}>
          {notice}
        </Banner>
      )}
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : claims === null ? (
        <SkeletonList count={3} label="Loading your claims…" />
      ) : claims.length === 0 ? (
        <Empty icon={<Receipt className="h-6 w-6" aria-hidden />} title="No claims yet" text="Snap your first receipt or start a claim for a trip." />
      ) : (
        <ClaimList claims={claims} onOpen={onOpen} />
      )}

      {capture && config && (
        <Dialog title="Confirm the receipt" description="Check what we read and fill in anything missing." onClose={() => setCapture(null)} size="lg">
          <ItemForm config={config} suggestion={capture.suggestion} receiptAttachmentId={capture.attachmentId} onSubmit={saveCaptured} onCancel={() => setCapture(null)} idPrefix="capture" />
        </Dialog>
      )}
      {creating && (
        <Dialog title="New claim" description="For example a trip or a month of expenses." onClose={() => setCreating(false)}>
          <form onSubmit={(e) => void createClaim(e)} className="space-y-3">
            <Field label="Title" required>
              <Input id="claim-title" value={title} maxLength={160} onChange={(e) => setTitle(e.target.value)} placeholder="Client visit, Leeds" />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" touch onClick={() => setCreating(false)}>
                Cancel
              </Button>
              <Button data-creates type="submit" touch disabled={!title.trim()}>
                Create
              </Button>
            </DialogFooter>
          </form>
        </Dialog>
      )}
    </div>
  );
}

function ApprovalsQueue({ onMe, onOpen, version }: { onMe: (m: Me) => void; onOpen: (id: string) => void; version: number }) {
  const [claims, setClaims] = useState<ClaimDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api<{ claims: ClaimDTO[]; me: Me }>("/api/spend/claims?view=team&limit=100");
      setClaims(r.claims);
      onMe(r.me);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load approvals");
    }
  }, [onMe]);
  useEffect(() => {
    void load();
  }, [load, version]);
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (claims === null) return <SkeletonList count={3} label="Loading approvals…" />;
  if (claims.length === 0) return <Empty title="Nothing to approve" text="Claims routed to you show up here, with policy flags highlighted." />;
  const flagged = claims.filter((c) => c.flag_count > 0).length;
  return (
    <div className="space-y-3">
      {flagged > 0 && <Banner tone="warn">{flagged} claim{flagged === 1 ? " has" : "s have"} lines flagged by the expense policy. Open a claim to approve, reject, or reject single lines.</Banner>}
      <ClaimList claims={claims} onOpen={onOpen} showStaff />
    </div>
  );
}
