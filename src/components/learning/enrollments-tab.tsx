"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, UserPlus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { confirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogFooter } from "@/components/ui/dialog";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Field } from "@/components/ui/field";
import { Checkbox, Input, Select } from "@/components/ui/input";
import { Pill, type Tone } from "@/components/ui/pill";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { useDebouncedValue } from "@/components/ui/hooks";
import type { EnrollmentDTO } from "@/lib/learning/enrollments";
import type { CourseListItem } from "@/lib/learning/courses";
import type { EnrollmentStatus } from "@/lib/learning/pure";
import { api, errText, fmtDay, type Notify } from "./shared";

const TONE: Record<EnrollmentStatus, Tone> = { active: "info", completed: "success", revoked: "neutral" };
const SOURCE: Record<EnrollmentDTO["source"], string> = { purchase: "Purchase", membership: "Membership", manual: "Manual", invite: "Invite", self: "Self sign-up" };

export function EnrollmentsTab({ notify }: { notify: Notify }) {
  const [courses, setCourses] = useState<CourseListItem[]>([]);
  const [courseId, setCourseId] = useState("");
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<EnrollmentDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    api<{ courses: CourseListItem[] }>("/api/learning/courses").then((r) => setCourses(r.courses.filter((c) => c.status !== "archived"))).catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (courseId) qs.set("course_id", courseId);
      if (status) qs.set("status", status);
      qs.set("limit", "200");
      setRows((await api<{ enrollments: EnrollmentDTO[] }>(`/api/learning/enrollments?${qs.toString()}`)).enrollments);
    } catch (e) {
      setError(errText(e, "Could not load learners"));
    }
  }, [courseId, status]);
  useEffect(() => {
    void load();
  }, [load]);

  async function setAccess(e: EnrollmentDTO, next: "active" | "revoked") {
    if (next === "revoked") {
      const ok = await confirmDialog({ title: `Remove ${e.learner_name ?? "this learner"}'s access?`, body: "Progress and any certificate are kept. You can restore access later.", confirmLabel: "Remove access", tone: "danger" });
      if (!ok) return;
    }
    try {
      await api(`/api/learning/enrollments/${e.id}`, { method: "PATCH", body: JSON.stringify({ status: next }) });
      notify({ tone: "success", text: next === "revoked" ? "Access removed." : "Access restored." });
      void load();
    } catch (err) {
      notify({ tone: "error", text: errText(err, "Could not update") });
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-3">
          <Field label="Course" className="min-w-[12rem]">
            <Select value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              <option value="">All courses</option>
              {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </Select>
          </Field>
          <Field label="Status" className="min-w-[9rem]">
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Any</option>
              <option value="active">In progress</option>
              <option value="completed">Completed</option>
              <option value="revoked">Removed</option>
            </Select>
          </Field>
        </div>
        <Button touch onClick={() => setAdding(true)} disabled={courses.length === 0}><UserPlus className="h-4 w-4" aria-hidden /> Enrol learner</Button>
      </div>
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !rows ? (
        <Loading label="Loading learners…" />
      ) : rows.length === 0 ? (
        <Empty icon={<Users className="h-5 w-5" aria-hidden />} title="No learners yet" text="Learners appear here when they buy a course, join through a membership, sign up for a free course or are enrolled by you." />
      ) : (
        <TableScroller label="Course learners">
          <table className="w-full min-w-[46rem] text-sm">
            <thead className={THEAD}>
              <tr>
                <th scope="col" className={TH}>Learner</th>
                <th scope="col" className={TH}>Course</th>
                <th scope="col" className={TH}>Progress</th>
                <th scope="col" className={TH}>Source</th>
                <th scope="col" className={TH}>Enrolled</th>
                <th scope="col" className={TH}>Status</th>
                <th scope="col" className={TH}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((e) => (
                <tr key={e.id} className="border-t border-border">
                  <td className="px-3 py-2"><span className="font-medium">{e.learner_name ?? "—"}</span>{e.staff_id && <span className="ms-1 text-xs text-muted-foreground">(staff)</span>}<span className="block text-xs text-muted-foreground">{e.learner_email ?? ""}</span></td>
                  <td className="px-3 py-2">{e.course_title}</td>
                  <td className="px-3 py-2 tabular-nums">{e.progress_pct}%</td>
                  <td className="px-3 py-2">{SOURCE[e.source]}</td>
                  <td className="px-3 py-2">{fmtDay(e.enrolled_at)}</td>
                  <td className="px-3 py-2"><Pill tone={TONE[e.status]}>{e.status === "active" ? "in progress" : e.status === "revoked" ? "removed" : "completed"}</Pill></td>
                  <td className="px-3 py-2 text-end">
                    <div className="flex justify-end gap-1">
                      {e.certificate && (
                        <Button asChild size="sm" variant="ghost" touch><a href={`/api/learning/enrollments/${e.id}/certificate`} target="_blank" rel="noopener noreferrer" aria-label={`Certificate ${e.certificate.number}`}><Download className="h-4 w-4" aria-hidden /></a></Button>
                      )}
                      {e.status === "revoked" ? (
                        <Button size="sm" variant="outline" touch onClick={() => void setAccess(e, "active")}>Restore</Button>
                      ) : (
                        <Button size="sm" variant="outline" touch onClick={() => void setAccess(e, "revoked")}>Remove</Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroller>
      )}
      {adding && <EnrollDialog courses={courses} defaultCourse={courseId} onClose={() => setAdding(false)} onDone={(created) => { setAdding(false); notify({ tone: "success", text: created ? "Learner enrolled." : "Already enrolled — nothing changed." }); void load(); }} />}
    </div>
  );
}

interface Person {
  id: string;
  name: string;
  email: string | null;
}

function EnrollDialog({ courses, defaultCourse, onClose, onDone }: { courses: CourseListItem[]; defaultCourse: string; onClose: () => void; onDone: (created: boolean) => void }) {
  const [courseId, setCourseId] = useState(defaultCourse || courses[0]?.id || "");
  const course = courses.find((c) => c.id === courseId);
  const staffMode = course?.visibility === "internal";
  const [q, setQ] = useState("");
  const dq = useDebouncedValue(q, 250);
  const [people, setPeople] = useState<Person[]>([]);
  const [picked, setPicked] = useState<Person | null>(null);
  const [notifyLearner, setNotifyLearner] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        if (staffMode) {
          const r = await api<{ staff: Array<{ id: string; display_name: string; email: string | null; active: boolean }> }>("/api/workforce/staff");
          const needle = dq.trim().toLowerCase();
          if (live) setPeople(r.staff.filter((s) => s.active && (!needle || s.display_name.toLowerCase().includes(needle))).slice(0, 20).map((s) => ({ id: s.id, name: s.display_name, email: s.email })));
        } else if (dq.trim().length >= 2) {
          const r = await api<{ contacts: Array<{ id: string; full_name: string; email: string | null }> }>(`/api/crm/contacts?q=${encodeURIComponent(dq.trim())}&limit=10`);
          if (live) setPeople(r.contacts.map((c) => ({ id: c.id, name: c.full_name, email: c.email })));
        } else if (live) setPeople([]);
      } catch {
        if (live) setPeople([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [dq, staffMode]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ created: boolean }>("/api/learning/enrollments", { method: "POST", body: JSON.stringify({ course_id: courseId, ...(staffMode ? { staff_id: picked.id } : { contact_id: picked.id }), notify: notifyLearner }) });
      onDone(r.created);
    } catch (err) {
      setError(errText(err, "Could not enrol"));
      setBusy(false);
    }
  }

  return (
    <Dialog title="Enrol a learner" description={staffMode ? "Internal courses are for staff profiles in Workforce." : "Pick a CRM contact. They get an email with their access link."} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {error && <Banner tone="error">{error}</Banner>}
        <Field label="Course">
          <Select value={courseId} onChange={(e) => { setCourseId(e.target.value); setPicked(null); }}>
            {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </Select>
        </Field>
        <Field label={staffMode ? "Find a staff member" : "Find a contact"}><Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or email" maxLength={100} /></Field>
        {people.length > 0 && (
          <ul className="max-h-48 space-y-1 overflow-y-auto" aria-label="Matches">
            {people.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => setPicked(p)} aria-pressed={picked?.id === p.id} className={`flex min-h-11 w-full flex-col items-start rounded-md border px-3 py-1.5 text-start text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0 ${picked?.id === p.id ? "border-primary bg-primary/5" : "border-border hover:bg-secondary/60"}`}>
                  <span className="font-medium">{p.name}</span>
                  {p.email && <span className="text-xs text-muted-foreground">{p.email}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        <Checkbox checked={notifyLearner} onChange={(e) => setNotifyLearner(e.target.checked)} label="Email the learner their access link" />
        <DialogFooter>
          <Button type="button" variant="outline" touch onClick={onClose}>Cancel</Button>
          <Button type="submit" touch disabled={!picked || busy}>{busy ? "Enrolling…" : picked ? `Enrol ${picked.name}` : "Enrol"}</Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
