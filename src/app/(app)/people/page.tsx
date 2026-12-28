"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight, Users } from "lucide-react";
import { Banner, Empty, ErrorState, Loading } from "@/components/ui/feedback";
import { Pill } from "@/components/ui/pill";
import { SearchField } from "@/components/ui/search-field";
import { Select } from "@/components/ui/input";
import { TableScroller, TH, THEAD } from "@/components/ui/table-scroller";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { PageContainer } from "@/components/page-container";
import { api } from "@/components/finance/shared";
import { cn } from "@/lib/utils";
import type { DirectoryEntry, OrgNode } from "@/lib/people/types";
import { OnboardingTab } from "./onboarding-tab";
import { ReviewsTab } from "./reviews-tab";
import { GoalsTab } from "./goals-tab";
import { OneOnOnesTab } from "./one-on-ones-tab";
import { PersonDrawer } from "./person-drawer";
import type { Me, Notice } from "./shared";

type Tab = "directory" | "org" | "onboarding" | "reviews" | "goals" | "one-on-ones";
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: "directory", label: "Directory" },
  { id: "org", label: "Org chart" },
  { id: "onboarding", label: "Onboarding" },
  { id: "reviews", label: "Reviews" },
  { id: "goals", label: "Goals" },
  { id: "one-on-ones", label: "1:1s" },
];

export default function PeoplePage() {
  return (
    <Suspense fallback={<PageContainer wide title="People"><Loading label="Loading people…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = TABS.some((t) => t.id === raw) ? (raw as Tab) : "directory";
  const [me, setMe] = useState<Me | null>(null);
  const [people, setPeople] = useState<DirectoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [personId, setPersonId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [m, d] = await Promise.all([api<Me>("/api/people/me"), api<{ people: DirectoryEntry[] }>("/api/people/directory")]);
      setMe(m);
      setPeople(d.people);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load people");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const setTab = (t: Tab) => router.replace(t === "directory" ? "/people" : `/people?tab=${t}`);
  const person = people?.find((p) => p.id === personId) ?? null;

  return (
    <PageContainer wide title="People" description="Directory and org chart, onboarding and offboarding, performance reviews, goals and private 1:1 notes." icon={<Users className="h-5 w-5" aria-hidden />}>
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      {error ? (
        <ErrorState message={error} onRetry={() => void load()} />
      ) : !me || !people ? (
        <Loading label="Loading people…" />
      ) : (
        <>
          <Tabs id="people-tabs" label="People" value={tab} onChange={setTab} className="mb-4 w-fit max-w-full" tabs={TABS} />
          <TabPanel id="people-tabs" value="directory" className={cn(tab !== "directory" && "hidden")}>{tab === "directory" && <Directory people={people} me={me} onOpen={setPersonId} />}</TabPanel>
          <TabPanel id="people-tabs" value="org" className={cn(tab !== "org" && "hidden")}>{tab === "org" && <OrgChart onOpen={setPersonId} />}</TabPanel>
          <TabPanel id="people-tabs" value="onboarding" className={cn(tab !== "onboarding" && "hidden")}>{tab === "onboarding" && <OnboardingTab me={me} people={people} notify={setNotice} />}</TabPanel>
          <TabPanel id="people-tabs" value="reviews" className={cn(tab !== "reviews" && "hidden")}>{tab === "reviews" && <ReviewsTab me={me} people={people} notify={setNotice} />}</TabPanel>
          <TabPanel id="people-tabs" value="goals" className={cn(tab !== "goals" && "hidden")}>{tab === "goals" && <GoalsTab me={me} people={people} notify={setNotice} />}</TabPanel>
          <TabPanel id="people-tabs" value="one-on-ones" className={cn(tab !== "one-on-ones" && "hidden")}>{tab === "one-on-ones" && <OneOnOnesTab me={me} notify={setNotice} />}</TabPanel>
        </>
      )}
      {person && me && people && (
        <PersonDrawer
          person={person}
          people={people}
          me={me}
          onClose={() => setPersonId(null)}
          onChanged={(msg) => {
            setNotice({ tone: "success", text: msg });
            void load();
          }}
        />
      )}
    </PageContainer>
  );
}

/* ───────────────────────────── Directory ───────────────────────────── */

function Directory({ people, me, onOpen }: { people: DirectoryEntry[]; me: Me; onOpen: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [dept, setDept] = useState("");
  const departments = useMemo(() => [...new Set(people.map((p) => p.department).filter((d): d is string => Boolean(d)))].sort(), [people]);
  const names = useMemo(() => new Map(people.map((p) => [p.id, p.display_name])), [people]);
  const needle = q.trim().toLowerCase();
  const rows = people.filter((p) => (!dept || p.department === dept) && (!needle || [p.display_name, p.role_title, p.email, p.department].some((v) => v?.toLowerCase().includes(needle))));
  if (people.length === 0) return <Empty icon={<Users className="h-5 w-5" aria-hidden />} title="No people yet" text="Staff profiles from Workforce and new hires from Recruiting appear here." />;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_14rem]">
        <SearchField value={q} onChange={setQ} label="Search people" placeholder="Name, title, email…" />
        <label className="block">
          <span className="sr-only">Department</span>
          <Select value={dept} onChange={(e) => setDept(e.target.value)}>
            <option value="">All departments</option>
            {departments.map((d) => <option key={d} value={d}>{d}</option>)}
          </Select>
        </label>
      </div>
      <TableScroller label="Employee directory">
        <table className="w-full text-sm">
          <thead className={THEAD}>
            <tr><th className={TH}>Name</th><th className={TH}>Title</th><th className={TH}>Department</th><th className={TH}>Manager</th><th className={TH}>Email</th></tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((p) => (
              <tr key={p.id}>
                <td className="px-3 py-2">
                  <button type="button" className="text-start font-medium text-primary underline-offset-2 hover:underline" onClick={() => onOpen(p.id)}>{p.display_name}</button>
                  {p.id === me.staff_id && <Pill tone="info" className="ms-2">You</Pill>}
                </td>
                <td className="px-3 py-2">{p.role_title ?? "—"}</td>
                <td className="px-3 py-2">{p.department ?? "—"}</td>
                <td className="px-3 py-2">{p.manager_id ? names.get(p.manager_id) ?? "—" : "—"}</td>
                <td className="px-3 py-2 whitespace-nowrap">{p.email ? <a href={`mailto:${p.email}`} className="hover:underline">{p.email}</a> : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroller>
      {rows.length === 0 && <p className="text-sm text-muted-foreground">Nobody matches.</p>}
    </div>
  );
}

/* ───────────────────────────── Org chart (accessible tree) ───────────────────────────── */

function OrgChart({ onOpen }: { onOpen: (id: string) => void }) {
  const [data, setData] = useState<{ roots: OrgNode[]; count: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => {
    api<{ roots: OrgNode[]; count: number }>("/api/people/org-chart")
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "Could not load the org chart"));
  }, []);
  if (error) return <ErrorState message={error} />;
  if (!data) return <Loading label="Loading org chart…" />;
  if (data.count === 0) return <Empty title="No reporting lines yet" text="Set a manager on each person (open them from the directory) to build the chart." />;
  const toggle = (id: string) => setCollapsed((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  const render = (nodes: OrgNode[], level: number): React.ReactNode => (
    <ul role={level === 1 ? "tree" : "group"} aria-label={level === 1 ? "Organisation chart" : undefined} className={cn(level > 1 && "ms-4 border-s border-border ps-3")}>
      {nodes.map((n) => {
        const open = !collapsed.has(n.id);
        return (
          <li key={n.id} role="treeitem" aria-level={level} aria-expanded={n.children.length ? open : undefined} aria-selected={false} className="py-1">
            <div className="flex items-center gap-1">
              {n.children.length > 0 ? (
                <button type="button" onClick={() => toggle(n.id)} aria-label={`${open ? "Collapse" : "Expand"} ${n.display_name}'s team`} className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {open ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronRight className="h-4 w-4" aria-hidden />}
                </button>
              ) : (
                <span className="inline-block w-7" aria-hidden />
              )}
              <button type="button" onClick={() => onOpen(n.id)} className="min-w-0 rounded px-1 text-start hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span className="font-medium">{n.display_name}</span>
                <span className="text-xs text-muted-foreground">{[n.role_title, n.department].filter(Boolean).length ? ` · ${[n.role_title, n.department].filter(Boolean).join(" · ")}` : ""}</span>
                {n.children.length > 0 && <span className="text-xs text-muted-foreground"> · {n.children.length} report{n.children.length === 1 ? "" : "s"}</span>}
              </button>
            </div>
            {n.children.length > 0 && open && render(n.children, level + 1)}
          </li>
        );
      })}
    </ul>
  );
  return <div className="rounded-lg border border-border bg-card p-3">{render(data.roots, 1)}</div>;
}
