"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input } from "@/components/ui/input";
import type { ProjectDTO } from "@/lib/projects/pure";
import { jsonFetch } from "./shared";

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Start the next project from this one. */
export function CopyProjectDialog({ project, onClose, onCopied }: { project: ProjectDTO; onClose: () => void; onCopied: (p: ProjectDTO) => void }) {
  const [name, setName] = useState(`Copy of ${project.name}`.slice(0, 200));
  const [startsOn, setStartsOn] = useState(today);
  const [keepPeople, setKeepPeople] = useState(true);
  const [keepCustomer, setKeepCustomer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const d = await jsonFetch<{ project: ProjectDTO }>(`/api/projects/${encodeURIComponent(project.id)}/duplicate`, {
        method: "POST",
        body: JSON.stringify({ name: name.trim(), starts_on: startsOn, keep_assignees: keepPeople, contact_id: keepCustomer ? project.contact_id : null }),
        fallback: "Could not copy the project",
      });
      onCopied(d.project);
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not copy the project");
      setBusy(false);
    }
  }

  return (
    <Dialog title="Copy project" description="Copies the settings, milestones and tasks. Everything starts open again. Time, expenses and the quote are not copied." onClose={onClose}>
      <form onSubmit={submit} className="space-y-3">
        {err && (
          <Banner tone="error" onDismiss={() => setErr(null)}>
            {err}
          </Banner>
        )}
        <Field label="Name" required>
          <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} />
        </Field>
        <Field label="Starts" required hint="All dates move to fit the new start.">
          <Input type="date" value={startsOn} onChange={(e) => setStartsOn(e.target.value)} required />
        </Field>
        <div className="flex flex-col gap-2">
          <Checkbox label="Keep the same people" checked={keepPeople} onChange={(e) => setKeepPeople(e.target.checked)} />
          {project.contact_id && <Checkbox label={`Keep the customer${project.contact_name ? ` (${project.contact_name})` : ""}`} checked={keepCustomer} onChange={(e) => setKeepCustomer(e.target.checked)} />}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" touch disabled={busy || !name.trim() || !startsOn}>
            {busy ? "Copying…" : "Copy project"}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
