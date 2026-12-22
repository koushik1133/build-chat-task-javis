"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Camera, Check, FileText, Loader2, Plus, RotateCcw, Send, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Drawer } from "@/components/ui/dialog";
import { Banner, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Pill, StatusPill } from "@/components/ui/pill";
import { api } from "@/components/finance/shared";
import { fmtDate } from "@/lib/money/format";
import { fmtMinorMoney as fmtMoney } from "@/lib/money/minor";
import { cn } from "@/lib/utils";
import { RECEIPT_ACCEPT } from "@/lib/spend/types.shared";
import type { ClaimDetail, ItemDTO, ItemInput, ReceiptSuggestion } from "@/lib/spend/types";
import { ItemForm, type ItemFormConfig } from "./item-form";
import { CLAIM_LABEL, CLAIM_TONE, STAGE_LABEL, ViolationPills, postForm } from "./shared";

function itemTitle(i: ItemDTO): string {
  if (i.kind === "mileage") return `Mileage · ${i.mileage_from ?? ""} → ${i.mileage_to ?? ""} (${i.distance ?? 0} ${i.distance_unit ?? ""})`;
  if (i.kind === "per_diem") return `Per diem · ${i.destination ?? ""} × ${i.days ?? 0}`;
  return i.merchant ?? "Receipt";
}

export function ClaimDrawer({ claimId, config, onClose, onChanged }: { claimId: string; config: ItemFormConfig; onClose: () => void; onChanged: () => void }) {
  const titleId = useId();
  const [claim, setClaim] = useState<ClaimDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [adding, setAdding] = useState<null | { attachmentId: string | null; suggestion: ReceiptSuggestion | null }>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<Record<string, string>>({});
  const [comment, setComment] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setClaim((await api<{ claim: ClaimDetail }>(`/api/spend/claims/${claimId}`)).claim);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load the claim");
    }
  }, [claimId]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(key: string, fn: () => Promise<{ claim?: ClaimDetail | null }>, ok: string) {
    setBusy(key);
    setNotice(null);
    try {
      const out = await fn();
      if (out.claim) setClaim(out.claim);
      else await load();
      setNotice({ tone: "success", text: ok });
      onChanged();
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "That didn't work" });
    } finally {
      setBusy(null);
    }
  }

  async function onReceipt(file: File | undefined) {
    if (!file) return;
    setBusy("upload");
    setNotice(null);
    try {
      const fd = new FormData();
      fd.set("file", file);
      fd.set("claim_id", claimId);
      const r = await postForm<{ attachment: { id: string }; suggestion: ReceiptSuggestion }>("/api/spend/receipts", fd);
      setAdding({ attachmentId: r.attachment.id, suggestion: r.suggestion });
    } catch (e) {
      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Upload failed" });
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function addItem(item: ItemInput) {
    const out = await api<{ claim: ClaimDetail }>(`/api/spend/claims/${claimId}/items`, { method: "POST", body: JSON.stringify(item) });
    setClaim(out.claim);
    setAdding(null);
    onChanged();
  }

  async function decide(decision: "approve" | "reject") {
    if (!claim) return;
    const rejected_items = Object.entries(rejecting).map(([id, reason]) => ({ id, reason: reason.trim() || "Not reimbursable" }));
    if (decision === "reject" && !(await confirmDialog({ title: "Reject the whole claim?", body: "The claimant can reopen it, fix it and submit again.", confirmLabel: "Reject claim", tone: "danger" }))) return;
    await run(decision, () => api(`/api/spend/claims/${claimId}/decide`, { method: "POST", body: JSON.stringify({ decision, comment: comment.trim() || null, rejected_items: decision === "approve" ? rejected_items : [] }) }), decision === "approve" ? (rejected_items.length ? "Approved with rejected lines." : "Approved.") : "Claim rejected.");
    setRejecting({});
    setComment("");
  }

  const header = (
    <div className="min-w-0">
      <h2 id={titleId} className="truncate text-base font-semibold">
        {claim?.title ?? "Claim"}
      </h2>
      {claim && (
        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <StatusPill status={claim.status} map={CLAIM_TONE} label={CLAIM_LABEL[claim.status]} />
          {claim.approval_stage && <span>Step: {STAGE_LABEL[claim.approval_stage] ?? claim.approval_stage}</span>}
          {claim.staff_name && <span>{claim.staff_name}</span>}
        </div>
      )}
    </div>
  );

  return (
    <Drawer labelledBy={titleId} header={header} onClose={onClose}>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !claim ? (
        <Loading label="Loading claim…" />
      ) : (
        <div className="space-y-5">
          {notice && (
            <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
              {notice.text}
            </Banner>
          )}
          <dl className="grid grid-cols-3 gap-2 rounded-lg border border-border p-3 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">Total</dt>
              <dd className="font-semibold tabular-nums">{fmtMoney(claim.total_minor, claim.currency)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Reimbursable</dt>
              <dd className="font-semibold tabular-nums">{fmtMoney(claim.reimbursable_minor, claim.currency)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Flags</dt>
              <dd className={cn("font-semibold tabular-nums", claim.flag_count > 0 && "text-amber-600 dark:text-amber-400")}>{claim.flag_count}</dd>
            </div>
          </dl>

          <section aria-labelledby={`${titleId}-items`}>
            <h3 id={`${titleId}-items`} className="mb-2 text-sm font-semibold">
              Lines ({claim.items.length})
            </h3>
            {claim.items.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">No lines yet. Snap a receipt or add mileage.</p>
            ) : (
              <ul className="space-y-2">
                {claim.items.map((i) => (
                  <li key={i.id} className={cn("rounded-lg border border-border p-3", i.status === "rejected" && "opacity-70")}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className={cn("break-words text-sm font-medium", i.status === "rejected" && "line-through")}>{itemTitle(i)}</p>
                        <p className="text-xs text-muted-foreground">
                          {fmtDate(i.spent_on)} · {i.category}
                          {i.original_currency !== claim.currency ? ` · ${fmtMoney(i.original_amount_minor, i.original_currency)} @ ${i.fx_rate ?? "?"}` : ""}
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {i.billable && <Pill tone="accent">Billable</Pill>}
                          {i.paid_by === "company_card" && <Pill tone="info">Company card</Pill>}
                          {i.status === "rejected" && <Pill tone="danger">Rejected{i.rejection_reason ? `: ${i.rejection_reason}` : ""}</Pill>}
                          {i.receipt_attachment_id && (
                            <a href={`/api/spend/claims/${claim.id}/receipts/${i.receipt_attachment_id}`} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                              <FileText className="h-3 w-3" aria-hidden /> Receipt
                            </a>
                          )}
                        </div>
                        <ViolationPills violations={i.violations} />
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-1">
                        <span className="text-sm font-semibold tabular-nums">{fmtMoney(i.amount_minor, claim.currency)}</span>
                        {claim.can_edit && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            touch
                            aria-label={`Remove ${itemTitle(i)}`}
                            disabled={busy === `del-${i.id}`}
                            onClick={() => void run(`del-${i.id}`, () => api(`/api/spend/claims/${claim.id}/items/${i.id}`, { method: "DELETE" }), "Line removed.")}
                          >
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </Button>
                        )}
                      </div>
                    </div>
                    {claim.can_decide && i.status !== "rejected" && (
                      <div className="mt-2 border-t border-border pt-2">
                        <Checkbox
                          label="Reject this line"
                          checked={i.id in rejecting}
                          onChange={(e) =>
                            setRejecting((r) => {
                              const next = { ...r };
                              if (e.target.checked) next[i.id] = "";
                              else delete next[i.id];
                              return next;
                            })
                          }
                        />
                        {i.id in rejecting && (
                          <Field label="Reason" className="mt-1">
                            <Input id={`reason-${i.id}`} value={rejecting[i.id]} maxLength={500} onChange={(e) => setRejecting((r) => ({ ...r, [i.id]: e.target.value }))} placeholder="e.g. personal expense" />
                          </Field>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {claim.can_edit &&
            (adding ? (
              <section aria-label="New line" className="rounded-lg border border-border p-3">
                <ItemForm config={config} suggestion={adding.suggestion} receiptAttachmentId={adding.attachmentId} onSubmit={addItem} onCancel={() => setAdding(null)} idPrefix={`drawer-${claim.id}`} />
              </section>
            ) : (
              <div className="flex flex-wrap gap-2">
                <input ref={fileRef} type="file" accept={RECEIPT_ACCEPT} capture="environment" className="sr-only" aria-label="Receipt photo or PDF" onChange={(e) => void onReceipt(e.target.files?.[0])} />
                <Button type="button" touch onClick={() => fileRef.current?.click()} disabled={busy === "upload"}>
                  {busy === "upload" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Camera className="h-4 w-4" aria-hidden />} Snap receipt
                </Button>
                <Button type="button" variant="outline" touch onClick={() => setAdding({ attachmentId: null, suggestion: null })}>
                  <Plus className="h-4 w-4" aria-hidden /> Add line
                </Button>
              </div>
            ))}

          {claim.can_decide && (
            <section aria-label="Decision" className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
              <Field label="Comment (optional)">
                <Textarea id={`comment-${claim.id}`} rows={2} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
              </Field>
              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <Button type="button" variant="outline" touch disabled={busy !== null} onClick={() => void decide("reject")}>
                  <X className="h-4 w-4" aria-hidden /> Reject claim
                </Button>
                <Button type="button" touch disabled={busy !== null} onClick={() => void decide("approve")}>
                  {busy === "approve" ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <Check className="h-4 w-4" aria-hidden />}
                  {Object.keys(rejecting).length ? `Approve the rest (${claim.items.filter((i) => i.status !== "rejected").length - Object.keys(rejecting).length})` : "Approve"}
                </Button>
              </div>
            </section>
          )}

          <div className="flex flex-wrap gap-2">
            {claim.can_edit && (
              <>
                <Button type="button" touch disabled={busy !== null || claim.items.length === 0} onClick={() => void run("submit", () => api(`/api/spend/claims/${claim.id}/submit`, { method: "POST" }), "Submitted for approval.")}>
                  <Send className="h-4 w-4" aria-hidden /> Submit
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  touch
                  disabled={busy !== null}
                  onClick={async () => {
                    if (!(await confirmDialog({ title: "Delete this draft?", body: "Its lines and receipts are removed.", confirmLabel: "Delete", tone: "danger" }))) return;
                    try {
                      await api(`/api/spend/claims/${claim.id}`, { method: "DELETE" });
                      onChanged();
                      onClose();
                    } catch (e) {
                      setNotice({ tone: "error", text: e instanceof Error ? e.message : "Could not delete" });
                    }
                  }}
                >
                  <Trash2 className="h-4 w-4" aria-hidden /> Delete draft
                </Button>
              </>
            )}
            {claim.status === "rejected" && !claim.can_decide && (
              <Button type="button" variant="outline" touch disabled={busy !== null} onClick={() => void run("reopen", () => api(`/api/spend/claims/${claim.id}/reopen`, { method: "POST" }), "Back to draft. Fix the lines and submit again.")}>
                <RotateCcw className="h-4 w-4" aria-hidden /> Reopen
              </Button>
            )}
          </div>

          {claim.approvals.length > 0 && (
            <section aria-labelledby={`${titleId}-trail`}>
              <h3 id={`${titleId}-trail`} className="mb-2 text-sm font-semibold">
                History
              </h3>
              <ol className="space-y-1 text-xs text-muted-foreground">
                {claim.approvals.map((a) => (
                  <li key={a.id}>
                    <time dateTime={a.created_at}>{fmtDate(a.created_at)}</time> · {STAGE_LABEL[a.stage] ?? a.stage} · {a.decision}
                    {a.rejected_item_ids.length ? ` (${a.rejected_item_ids.length} line${a.rejected_item_ids.length === 1 ? "" : "s"} rejected)` : ""}
                    {a.comment ? ` — ${a.comment}` : ""}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}
