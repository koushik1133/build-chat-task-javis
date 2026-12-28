"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input } from "@/components/ui/input";
import type { Notice } from "@/app/(app)/settings/security/page";
import { securityFetch } from "./api";
import { Card } from "./card";

interface Data { policy: { require_two_step: boolean; grace_until: string | null; accept_sso: boolean; grace_days_left: number | null }; can_edit: boolean }

/** Workspace rule. Hidden for people who cannot open workspace settings. */
export function PolicyCard({ notify }: { notify: (n: Notice) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [required, setRequired] = useState(false);
  const [sso, setSso] = useState(false);
  const [date, setDate] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const d = await securityFetch<Data>("/api/org-security");
      setData(d);
      setRequired(d.policy.require_two_step);
      setSso(d.policy.accept_sso);
      setDate(d.policy.grace_until ? d.policy.grace_until.slice(0, 10) : "");
    } catch {
      setData(null);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return null;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await securityFetch("/api/org-security", "PUT", { require_two_step: required, grace_until: required && date ? new Date(`${date}T23:59:59Z`).toISOString() : null, accept_sso: sso });
      notify({ tone: "success", text: required ? "Two step sign in is now required in this workspace." : "The rule was saved." });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That did not work. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="Workspace rule" text="Applies to everyone who signs in to this workspace, on every page and request. API keys are not affected.">
      <form onSubmit={(e) => void save(e)} className="space-y-4">
        {error && <Banner tone="error">{error}</Banner>}
        {data.policy.require_two_step && data.policy.grace_days_left !== null && data.policy.grace_days_left > 0 && (
          <Banner tone="info">
            People without it can still sign in for {data.policy.grace_days_left} more {data.policy.grace_days_left === 1 ? "day" : "days"}.
          </Banner>
        )}
        <Checkbox label="Require two step sign in" checked={required} disabled={!data.can_edit || busy} onChange={(e) => setRequired(e.target.checked)} />
        {required && (
          <>
            <Field label="Grace date" hint="Until the end of this day (UTC), people without it can still sign in. Leave empty to require it now. At most 90 days away.">
              <Input type="date" value={date} disabled={!data.can_edit || busy} onChange={(e) => setDate(e.target.value)} className="max-w-52" />
            </Field>
            <Checkbox label="Count sign in through your identity provider" checked={sso} disabled={!data.can_edit || busy} onChange={(e) => setSso(e.target.checked)} />
          </>
        )}
        {data.can_edit && (
          <div>
            <Button type="submit" touch disabled={busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />} Save rule
            </Button>
          </div>
        )}
      </form>
    </Card>
  );
}
