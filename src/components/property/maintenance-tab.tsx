"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { AttachmentPanel } from "@/components/attachments/attachment-panel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/input";
import { Empty, ErrorState, SkeletonList } from "@/components/ui/feedback";
import { Pill, StatusPill } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { useFormat } from "@/components/i18n/provider";
import { SideDrawer } from "@/components/manufacturing/shared";
import type { MaintenanceDTO } from "@/lib/property/maintenance";
import { BILL_TO, MAINTENANCE_CATEGORIES, PRIORITIES } from "@/lib/property/pure.shared";
import type { PropertyDTO, UnitDTO } from "@/lib/property/store";
import { Facts, FormDialog, label, moneyText, opts, post, STATUS, useAction, useLoad, type Notify } from "./shared";

export function MaintenanceTab({ notify, canApprove }: { notify: Notify; canApprove: boolean }) {
  const [all, setAll] = useState(false);
  const list = useLoad<{ requests: MaintenanceDTO[] }>(`/api/property/maintenance${all ? "" : "?status=open"}`);
  const properties = useLoad<{ properties: PropertyDTO[] }>("/api/property/properties");
  const units = useLoad<{ units: UnitDTO[] }>("/api/property/units");
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { date, money } = useFormat();
  if (list.error) return <ErrorState message={list.error} onRetry={() => void list.reload()} />;
  if (!list.data) return <SkeletonList count={4} label="Loading repairs…" />;
  const current = list.data.requests.find((r) => r.id === open) ?? null;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3"><Checkbox label="Show closed" checked={all} onChange={(e) => setAll(e.target.checked)} /><Button className="ms-auto" size="sm" touch disabled={!properties.data?.properties.length} onClick={() => setCreating(true)}><Plus className="h-4 w-4" aria-hidden /> Log a repair</Button></div>
      {list.data.requests.length === 0 ? <Empty title="No open repairs" text="Tenants can report problems with photos in their portal." /> : (
        <TableScroller label="Repairs">
          <table className="w-full min-w-[720px] text-sm">
            <thead className={THEAD}><tr><th className={TH}>Repair</th><th className={TH}>Where</th><th className={TH}>Priority</th><th className={TH}>Estimate</th><th className={TH}>Assigned</th><th className={TH}>Status</th></tr></thead>
            <tbody>{list.data.requests.map((r) => <tr key={r.id} className="border-t border-border"><td className="px-3 py-2"><button type="button" className="min-h-11 text-start font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0" onClick={() => setOpen(r.id)}><bdi>{r.title}</bdi></button><div className="text-xs text-muted-foreground">{r.source === "portal" ? `From ${r.reporter_name ?? "tenant"}, ` : ""}{date(r.created_at)}</div></td><td className="px-3 py-2">{[r.property_name, r.unit_name].filter(Boolean).join(", ")}</td><td className="px-3 py-2"><Pill tone={r.priority === "urgent" ? "danger" : r.priority === "high" ? "warning" : "neutral"}>{label(r.priority)}</Pill></td><td className="px-3 py-2 tabular-nums">{r.cost_minor || r.estimate_minor ? money(r.cost_minor || r.estimate_minor, r.currency) : "—"}</td><td className="px-3 py-2">{r.staff_name ?? r.supplier_name ?? "—"}</td><td className="px-3 py-2"><StatusPill status={r.status} map={STATUS} /></td></tr>)}</tbody>
          </table>
        </TableScroller>
      )}
      {creating && properties.data && (
        <FormDialog
          title="Log a repair"
          fields={[
            { key: "where", label: "Where", type: "select", full: true, options: properties.data.properties.flatMap((p) => [{ value: `p:${p.id}`, label: p.name }, ...(units.data?.units ?? []).filter((u) => u.property_id === p.id).map((u) => ({ value: `u:${u.id}`, label: `${p.name}, ${u.name}${u.tenant_name ? ` (${u.tenant_name})` : ""}` }))]) },
            { key: "title", label: "What is wrong", required: true, full: true }, { key: "description", label: "Details", type: "textarea" },
            { key: "category", label: "Category", type: "select", options: opts(MAINTENANCE_CATEGORIES) }, { key: "priority", label: "Priority", type: "select", options: opts(PRIORITIES), initial: "normal" },
          ]}
          onClose={() => setCreating(false)}
          onSave={async (b) => {
            const { where, ...rest } = b;
            const unit = String(where).startsWith("u:") ? units.data?.units.find((u) => u.id === String(where).slice(2)) : undefined;
            await post("/api/property/maintenance", { ...rest, property_id: unit ? unit.property_id : String(where).slice(2), ...(unit ? { unit_id: unit.id, lease_id: unit.lease_id } : {}) });
            setCreating(false);
            notify({ tone: "success", text: "Repair logged" });
            await list.reload();
          }}
        />
      )}
      {current && <RepairDrawer r={current} canApprove={canApprove} notify={notify} onClose={() => setOpen(null)} reload={list.reload} />}
    </div>
  );
}

function RepairDrawer({ r, canApprove, notify, onClose, reload }: { r: MaintenanceDTO; canApprove: boolean; notify: Notify; onClose: () => void; reload: () => Promise<void> }) {
  const [form, setForm] = useState<"estimate" | "assign" | "complete" | "decline" | null>(null);
  const staff = useLoad<{ staff: Array<{ id: string; display_name: string }> }>("/api/workforce/staff");
  const suppliers = useLoad<{ suppliers: Array<{ id: string; name: string }> }>("/api/suppliers");
  const { busy, run } = useAction(notify);
  const { money, date } = useFormat();
  const closed = ["done", "declined", "cancelled"].includes(r.status);
  const submit = async (json: Record<string, unknown>, done: string) => {
    await post(`/api/property/maintenance/${r.id}`, json);
    setForm(null);
    notify({ tone: "success", text: done });
    await reload();
  };
  return (
    <SideDrawer title={<bdi>{r.title}</bdi>} onClose={onClose}>
      <div className="space-y-5 p-4">
        <Facts items={[["Status", <StatusPill key="s" status={r.status} map={STATUS} />], ["Where", [r.property_name, r.unit_name].filter(Boolean).join(", ")], ["Reported by", r.reporter_name ?? "Team"], ["Category", label(r.category)], ["Estimate", r.estimate_minor ? money(r.estimate_minor, r.currency) : "—"], ["Needs approval above", r.limit_minor ? money(r.limit_minor, r.currency) : "No limit"], ["Approval", r.approval_status === "approved" ? `Up to ${money(r.approved_minor, r.currency)}` : label(r.approval_status)], ["Billed to", label(r.bill_to)], ["Cost", r.cost_minor ? money(r.cost_minor, r.currency) : "—"], ["Done", r.completed_at ? date(r.completed_at) : "—"]]} />
        {r.description && <p dir="auto" className="whitespace-pre-wrap rounded-md border border-border p-3 text-sm">{r.description}</p>}
        <div className="flex flex-wrap gap-2">
          {r.approval_status === "pending" && canApprove && <Button size="sm" touch disabled={busy} onClick={() => void run(() => post(`/api/property/maintenance/${r.id}`, { action: "approve" }), "Approved", reload)}>Approve {money(r.estimate_minor, r.currency)}</Button>}
          {r.approval_status === "pending" && !canApprove && <p className="text-sm text-muted-foreground">Waiting for an owner, admin or manager to approve.</p>}
          {!closed && <Button size="sm" variant="outline" touch onClick={() => setForm("estimate")}>Estimate</Button>}
          {!closed && <Button size="sm" variant="outline" touch disabled={r.approval_status === "pending"} onClick={() => setForm("assign")}>Assign</Button>}
          {!closed && <Button size="sm" variant="outline" touch disabled={r.approval_status === "pending"} onClick={() => setForm("complete")}>Complete</Button>}
          {!closed && canApprove && <Button size="sm" variant="ghost" touch onClick={() => setForm("decline")}>Decline…</Button>}
          {r.ticket_id && <Button asChild size="sm" variant="ghost" touch><a href="/helpdesk">Ticket</a></Button>}
          {r.job_id && <Button asChild size="sm" variant="ghost" touch><a href="/dispatch">Job</a></Button>}
        </div>
        <section aria-labelledby="rp-files"><h3 id="rp-files" className="mb-2 text-sm font-semibold">Photos</h3><AttachmentPanel entityKind="maintenance_request" entityId={r.id} allowPortal compact /></section>
      </div>
      {form === "estimate" && <FormDialog title="Estimate" currency={r.currency} fields={[{ key: "estimate_minor", label: "Estimate", type: "money", required: true, initial: r.estimate_minor ? moneyText(r.estimate_minor, r.currency) : "" }, { key: "bill_to", label: "Bill to", type: "select", options: opts(r.lease_id ? BILL_TO : BILL_TO.filter((b) => b !== "tenant")), initial: r.bill_to }]} onClose={() => setForm(null)} onSave={(b) => submit({ action: "estimate", ...b }, "Estimate saved")} />}
      {form === "assign" && <FormDialog title="Assign" intro="Choosing a team member creates a job on the dispatch board." fields={[{ key: "staff_id", label: "Team member", type: "select", options: [{ value: "", label: "Nobody" }, ...(staff.data?.staff ?? []).map((s) => ({ value: s.id, label: s.display_name }))], initial: r.staff_id ?? "" }, { key: "supplier_id", label: "Supplier", type: "select", options: [{ value: "", label: "None" }, ...(suppliers.data?.suppliers ?? []).map((s) => ({ value: s.id, label: s.name }))], initial: r.supplier_id ?? "" }, { key: "scheduled_start", label: "Visit starts", type: "datetime" }, { key: "scheduled_end", label: "Visit ends", type: "datetime" }]} onClose={() => setForm(null)} onSave={(b) => submit({ action: "assign", ...b }, "Assigned")} />}
      {form === "complete" && <FormDialog title="Complete" currency={r.currency} intro={r.bill_to === "tenant" ? "The tenant is charged this amount." : r.bill_to === "owner" ? "This comes off the owner's next statement." : "This is recorded as your expense."} fields={[{ key: "cost_minor", label: "Final cost", type: "money", required: true, initial: r.estimate_minor ? moneyText(r.estimate_minor, r.currency) : "0" }]} onClose={() => setForm(null)} onSave={(b) => submit({ action: "complete", ...b }, "Repair completed")} />}
      {form === "decline" && <FormDialog title="Decline repair" saveLabel="Decline" fields={[{ key: "reason", label: "Reason", type: "textarea", required: true }]} onClose={() => setForm(null)} onSave={(b) => submit({ action: "decline", ...b }, "Declined")} />}
    </SideDrawer>
  );
}

