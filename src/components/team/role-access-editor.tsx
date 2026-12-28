"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, RotateCcw, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { Banner } from "@/components/ui/feedback";
import { AREA_INFO, DEFAULT_MATRIX, allowedLevels, levelOf, type AdjustableRole, type Area, type AreaPermission, type PermissionLevel } from "@/lib/auth/roles";

/**
 * Settings > Team: what each role below admin can open and change. The owner adjusts it; everyone else sees it.
 * Books and bank is listed first because it is the one staff roles do not get by default.
 */

interface RolesPayload {
  effective: Record<AdjustableRole, Record<Area, AreaPermission>>;
  defaults: Record<AdjustableRole, Record<Area, AreaPermission>>;
  roles: AdjustableRole[];
  areas: Area[];
  canAdjust: boolean;
}

const ROLE_LABEL: Record<AdjustableRole, string> = { manager: "Manager", member: "Staff member", viewer: "Viewer" };
const ROLE_BLURB: Record<AdjustableRole, string> = {
  manager: "Runs the day to day. Can change most things but cannot manage the team or settings.",
  member: "Everyday staff such as a cashier or stylist. Works with customers, bookings and the till.",
  viewer: "Can look but never change anything.",
};
const LEVEL_LABEL: Record<PermissionLevel, string> = { none: "No access", view: "Can view", edit: "Can view and change" };

export function RoleAccessEditor() {
  const [data, setData] = useState<RolesPayload | null>(null);
  const [role, setRole] = useState<AdjustableRole>("member");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/team/roles", { cache: "no-store" });
      if (!res.ok) throw new Error(res.status === 403 ? "Your role cannot view this." : "Could not load role access.");
      setData((await res.json()) as RolesPayload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load role access.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function put(body: Record<string, unknown>, key: string, done: string) {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/team/roles", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json().catch(() => null)) as (RolesPayload & { detail?: string; error?: string }) | null;
      if (!res.ok || !out) throw new Error(out?.detail ?? "Could not save that change.");
      setData(out);
      setNotice(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save that change.");
    } finally {
      setBusy(null);
    }
  }

  if (!data) {
    return (
      <section className="mt-8 rounded-xl border border-border bg-card p-5" aria-busy={!error}>
        <h2 className="text-sm font-semibold">What each role can access</h2>
        {error ? (
          <div className="mt-3 space-y-2">
            <Banner tone="error">{error}</Banner>
            <Button variant="outline" size="sm" touch onClick={() => { setError(null); void load(); }}>Try again</Button>
          </div>
        ) : <p className="mt-3 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> Loading…</p>}
      </section>
    );
  }

  // Books and bank first, then the rest in the usual order.
  const areas = [...data.areas].sort((a, b) => (a === "books" ? -1 : b === "books" ? 1 : 0));
  const changed = areas.filter((a) => levelOf(data.effective[role][a]) !== levelOf(DEFAULT_MATRIX[role][a]));

  return (
    <section className="mt-8 rounded-xl border border-border bg-card p-4 sm:p-5" aria-labelledby="role-access-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="role-access-heading" className="flex items-center gap-2 text-sm font-semibold">
            <ShieldCheck className="h-4 w-4" aria-hidden /> What each role can access
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Owners and admins can always open everything. Choose what the other roles can open.{" "}
            {data.canAdjust ? "Changes apply straight away and are recorded in the audit log." : "Only the workspace owner can change this."}
          </p>
        </div>
      </div>

      {error && <Banner tone="error" onDismiss={() => setError(null)}>{error}</Banner>}
      {notice && <Banner tone="success" onDismiss={() => setNotice(null)}>{notice}</Banner>}

      <Tabs
        id="role-access"
        label="Role"
        className="mt-4"
        tabs={data.roles.map((r) => ({ id: r, label: ROLE_LABEL[r] }))}
        value={role}
        onChange={setRole}
      />
      <TabPanel id="role-access" value={role}>
        <p className="mt-3 text-sm text-muted-foreground">{ROLE_BLURB[role]}</p>
        <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
          {areas.map((area) => {
            const level = levelOf(data.effective[role][area]);
            const isDefault = level === levelOf(DEFAULT_MATRIX[role][area]);
            const options = allowedLevels(role, area);
            const id = `access-${role}-${area}`;
            return (
              <li key={area} className={`flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between ${area === "books" ? "bg-amber-500/5" : ""}`}>
                <div className="min-w-0">
                  <label htmlFor={id} className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {AREA_INFO[area].label}
                    {area === "books" && <Pill tone="warning">Sensitive</Pill>}
                    {!isDefault && <Pill tone="info">Changed</Pill>}
                  </label>
                  <p className="text-xs text-muted-foreground">{AREA_INFO[area].help}</p>
                </div>
                <Select
                  id={id}
                  value={level}
                  disabled={!data.canAdjust || busy !== null || options.length < 2}
                  onChange={(e) => void put({ role, area, level: e.target.value }, id, `${ROLE_LABEL[role]} access to ${AREA_INFO[area].label.toLowerCase()} updated.`)}
                  className="w-full sm:w-52"
                >
                  {options.map((o) => (
                    <option key={o} value={o}>{LEVEL_LABEL[o]}</option>
                  ))}
                </Select>
              </li>
            );
          })}
        </ul>
        {data.canAdjust && changed.length > 0 && (
          <Button
            variant="outline"
            touch
            className="mt-3"
            disabled={busy !== null}
            onClick={() => {
              if (window.confirm(`Put ${ROLE_LABEL[role]} back to the standard access? ${changed.length} change${changed.length === 1 ? "" : "s"} will be undone.`)) {
                void put({ role, reset: true }, `reset-${role}`, `${ROLE_LABEL[role]} is back to the standard access.`);
              }
            }}
          >
            {busy === `reset-${role}` ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden /> : <RotateCcw className="h-4 w-4" aria-hidden />} Reset to standard access
          </Button>
        )}
      </TabPanel>
    </section>
  );
}
