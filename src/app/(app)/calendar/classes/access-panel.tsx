"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { api } from "@/components/finance/shared";
import { ACCESS_MODES, type AccessMode } from "@/lib/scheduling/class-access-pure";

type Notice = { tone: "success" | "error" | "warn"; text: string };
interface Plan {
  id: string;
  name: string;
  active: boolean;
}
interface Rule {
  booking_type_id: string;
  mode: AccessMode;
  planIds: string[];
  discountBp: number;
}

const MODE_LABEL: Record<AccessMode, string> = {
  open: "Anyone can book (members and non-members the same)",
  members_only: "Members only",
  members_free: "Free for members, others book as usual",
  members_discount: "Members get a discount, others book as usual",
};
const MODE_HINT: Record<AccessMode, string> = {
  open: "A membership changes nothing for this class.",
  members_only: "Only people with an active membership can book. Their seat is included, so no session credit is used.",
  members_free: "Members book without using a session credit or paying. Everyone else uses a credit if the class needs one.",
  members_discount: "Members see and book at the discounted price. Their seat is marked with the discount so you can collect the right amount.",
};

/** Who can book a class and what a membership gives. Order at booking: membership, then a session credit, then payment. */
export function AccessPanel({ typeId, onNotice }: { typeId: string; onNotice: (n: Notice) => void }) {
  const [plans, setPlans] = useState<Plan[]>([]);
  // Plans are billing's: without that access the list cannot be read, which is not the same as there being none.
  const [plansFailed, setPlansFailed] = useState(false);
  const [mode, setMode] = useState<AccessMode>("open");
  const [planIds, setPlanIds] = useState<string[]>([]);
  const [percent, setPercent] = useState("10");
  const [busy, setBusy] = useState(false);
  // Until the saved rule has been read the panel shows "anyone can book"; saving then would open a members-only class.
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    api<{ plans: Plan[] }>("/api/memberships/plans").then((r) => setPlans(r.plans.filter((p) => p.active))).catch(() => setPlansFailed(true));
  }, []);
  useEffect(() => {
    let live = true;
    setLoaded(false);
    setLoadFailed(false);
    api<{ rules: Rule[] }>("/api/memberships/class-access")
      .then((r) => {
        if (!live) return;
        const hit = r.rules.find((x) => x.booking_type_id === typeId) ?? null;
        setMode(hit?.mode ?? "open");
        setPlanIds(hit?.planIds ?? []);
        setPercent(hit && hit.discountBp > 0 ? String(hit.discountBp / 100) : "10");
        setLoaded(true);
      })
      .catch(() => {
        if (live) setLoadFailed(true);
      });
    return () => {
      live = false;
    };
  }, [typeId]);

  async function save() {
    setBusy(true);
    try {
      await api(`/api/memberships/class-access/${typeId}`, { method: "PUT", body: JSON.stringify({ mode, plan_ids: mode === "open" ? [] : planIds, ...(mode === "members_discount" ? { discount_percent: Number(percent) || 0 } : {}) }) });
      onNotice({ tone: "success", text: "Who can book is saved." });
    } catch (err) {
      onNotice({ tone: "error", text: err instanceof Error ? err.message : "Could not save" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-border p-3" aria-labelledby="access-h">
      <div>
        <h2 id="access-h" className="text-sm font-semibold">Memberships and this class</h2>
        <p className="text-xs text-muted-foreground">Order at booking: the membership first, then a session credit, then payment. The booking pages tell visitors which applies.</p>
      </div>
      {loadFailed && <Banner tone="error">Could not read who can book this class, so it cannot be changed right now. Reload the page to try again.</Banner>}
      <Field label="Who can book" hint={MODE_HINT[mode]}>
        <Select value={mode} disabled={!loaded} onChange={(e) => setMode(e.target.value as AccessMode)}>
          {ACCESS_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </Select>
      </Field>
      {mode !== "open" && (
        <fieldset className="space-y-1">
          <legend className="mb-1 text-xs font-medium">Which plans count</legend>
          {plans.length === 0 && <p className="text-xs text-muted-foreground">{plansFailed ? `The plans could not be loaded (seeing them needs billing access).${planIds.length > 0 ? " The plans already chosen are kept." : ""}` : "No plans yet. Create one under Memberships."}</p>}
          {planIds.length === 0 && plans.length > 0 && <p className="text-xs text-muted-foreground">None ticked: members of any plan count.</p>}
          <div className="flex flex-wrap gap-x-5 gap-y-1">
            {plans.map((p) => (
              <Checkbox key={p.id} label={p.name} checked={planIds.includes(p.id)} onChange={(e) => setPlanIds(e.target.checked ? [...planIds, p.id] : planIds.filter((x) => x !== p.id))} />
            ))}
          </div>
        </fieldset>
      )}
      {mode === "members_discount" && (
        <Field label="Members save (%)" className="max-w-40"><Input type="number" min={1} max={100} step="any" value={percent} onChange={(e) => setPercent(e.target.value)} /></Field>
      )}
      <Button size="sm" touch onClick={() => void save()} disabled={busy || !loaded}>{busy ? "Saving…" : "Save"}</Button>
    </section>
  );
}
