/**
 * People ops constants, DTOs and pure rules (client-safe: no DB imports).
 * Visibility rules for reviews and 1:1 notes live here so the libs, the
 * routes and the unit tests share one definition.
 */

export const CHECKLIST_KINDS = ["onboarding", "offboarding"] as const;
export type ChecklistKind = (typeof CHECKLIST_KINDS)[number];

export const TASK_ASSIGNEES = ["staff", "manager", "it", "hr"] as const;
export type TaskAssignee = (typeof TASK_ASSIGNEES)[number];
export const ASSIGNEE_LABELS: Record<TaskAssignee, string> = { staff: "New hire / employee", manager: "Manager", it: "IT", hr: "HR / people team" };

export interface TemplateTask {
  title: string;
  assignee: TaskAssignee;
  /** Days relative to the anchor (start date for onboarding, last day for offboarding). Negative = before. */
  due_offset_days: number;
}

export const DEFAULT_ONBOARDING_TASKS: readonly TemplateTask[] = [
  { title: "Send welcome email with first-day details", assignee: "hr", due_offset_days: -5 },
  { title: "Prepare laptop, accounts and access", assignee: "it", due_offset_days: -2 },
  { title: "Sign contract and policies", assignee: "staff", due_offset_days: 0 },
  { title: "Submit tax and payroll details", assignee: "staff", due_offset_days: 2 },
  { title: "Team introductions and buddy assigned", assignee: "manager", due_offset_days: 0 },
  { title: "30-day goals agreed", assignee: "manager", due_offset_days: 7 },
  { title: "First 1:1 check-in", assignee: "manager", due_offset_days: 14 },
];

export const DEFAULT_OFFBOARDING_TASKS: readonly TemplateTask[] = [
  { title: "Confirm last working day and final pay", assignee: "hr", due_offset_days: -10 },
  { title: "Knowledge handover plan", assignee: "manager", due_offset_days: -7 },
  { title: "Exit interview", assignee: "hr", due_offset_days: -2 },
  { title: "Return equipment", assignee: "staff", due_offset_days: 0 },
  { title: "Revoke accounts and access", assignee: "it", due_offset_days: 0 },
];

export const REVIEW_KINDS = ["self", "manager", "peer"] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];
export const CYCLE_STATUSES = ["draft", "active", "closed"] as const;
export type CycleStatus = (typeof CYCLE_STATUSES)[number];
export const RATING_SCALES = [3, 4, 5, 10] as const;

export const GOAL_KINDS = ["goal", "objective", "key_result"] as const;
export type GoalKind = (typeof GOAL_KINDS)[number];
export const GOAL_STATUSES = ["on_track", "at_risk", "off_track", "done"] as const;
export type GoalStatus = (typeof GOAL_STATUSES)[number];

export const EMPLOYEE_DOC_KINDS = ["contract", "id", "tax", "certificate", "policy", "other"] as const;
export type EmployeeDocKind = (typeof EMPLOYEE_DOC_KINDS)[number];

export interface DirectoryEntry {
  id: string;
  display_name: string;
  email: string | null;
  phone: string | null;
  role_title: string | null;
  department: string | null;
  location: string | null;
  manager_id: string | null;
  start_date: string | null;
  active: boolean;
  has_login: boolean;
}

export interface OrgNode {
  id: string;
  display_name: string;
  role_title: string | null;
  department: string | null;
  children: OrgNode[];
}

/**
 * Build an org chart forest from manager links. Profiles whose manager is
 * missing/inactive, or who sit on a manager cycle, become roots so every
 * person appears exactly once. Children sorted by name. Pure.
 */
export function buildOrgTree(people: ReadonlyArray<Pick<DirectoryEntry, "id" | "display_name" | "role_title" | "department" | "manager_id">>): OrgNode[] {
  const byId = new Map(people.map((p) => [p.id, p]));
  const parentOf = (id: string): string | null => {
    const m = byId.get(id)?.manager_id ?? null;
    return m && m !== id && byId.has(m) ? m : null;
  };
  // A node is on/under a cycle when walking up never reaches a root.
  const effectiveParent = new Map<string, string | null>();
  for (const p of people) {
    const seen = new Set<string>([p.id]);
    let cur = parentOf(p.id);
    let cyclic = false;
    while (cur) {
      if (seen.has(cur)) {
        cyclic = true;
        break;
      }
      seen.add(cur);
      cur = parentOf(cur);
    }
    effectiveParent.set(p.id, cyclic ? null : parentOf(p.id));
  }
  const nodes = new Map<string, OrgNode>(people.map((p) => [p.id, { id: p.id, display_name: p.display_name, role_title: p.role_title, department: p.department, children: [] }]));
  const roots: OrgNode[] = [];
  for (const p of people) {
    const parent = effectiveParent.get(p.id);
    const node = nodes.get(p.id) as OrgNode;
    if (parent) nodes.get(parent)?.children.push(node);
    else roots.push(node);
  }
  const sort = (list: OrgNode[]) => {
    list.sort((a, b) => a.display_name.localeCompare(b.display_name));
    for (const n of list) sort(n.children);
  };
  sort(roots);
  return roots;
}

/** Would setting `staffId`'s manager to `managerId` create a reporting loop? Pure. */
export function wouldCreateCycle(managerOf: ReadonlyMap<string, string | null>, staffId: string, managerId: string | null): boolean {
  if (!managerId) return false;
  if (managerId === staffId) return true;
  const seen = new Set<string>();
  let cur: string | null = managerId;
  while (cur) {
    if (cur === staffId) return true;
    if (seen.has(cur)) return false;
    seen.add(cur);
    cur = managerOf.get(cur) ?? null;
  }
  return false;
}

/** YYYY-MM-DD + n days (UTC calendar math). Pure. */
export function addDaysYmd(ymd: string, n: number): string {
  const t = Date.parse(`${ymd}T00:00:00Z`);
  return new Date(t + n * 86_400_000).toISOString().slice(0, 10);
}

export interface ChecklistTaskDTO {
  id: string;
  checklist_id: string;
  position: number;
  title: string;
  assignee: TaskAssignee;
  assignee_user_id: string | null;
  due_on: string | null;
  done_at: string | null;
  done_by: string | null;
}

export interface ChecklistDTO {
  id: string;
  kind: ChecklistKind;
  template_id: string | null;
  staff_id: string;
  staff_name: string | null;
  title: string;
  anchor_date: string;
  status: "open" | "completed" | "cancelled";
  completed_at: string | null;
  created_at: string;
  progress: { done: number; total: number; overdue: number };
  tasks?: ChecklistTaskDTO[];
}

export function checklistProgress(tasks: ReadonlyArray<Pick<ChecklistTaskDTO, "done_at" | "due_on">>, today: string): { done: number; total: number; overdue: number } {
  let done = 0;
  let overdue = 0;
  for (const t of tasks) {
    if (t.done_at) done++;
    else if (t.due_on && t.due_on < today) overdue++;
  }
  return { done, total: tasks.length, overdue };
}

export interface ChecklistTemplateDTO {
  id: string;
  kind: ChecklistKind;
  name: string;
  tasks: TemplateTask[];
  is_default: boolean;
  updated_at: string;
}

/* ---------- reviews ---------- */

export interface ReviewQuestion {
  key: string;
  label: string;
}

export const DEFAULT_REVIEW_QUESTIONS: readonly ReviewQuestion[] = [
  { key: "achievements", label: "What went well this period?" },
  { key: "growth", label: "What could be improved?" },
  { key: "next", label: "Focus for the next period" },
];

export interface CycleDTO {
  id: string;
  name: string;
  period_start: string | null;
  period_end: string | null;
  status: CycleStatus;
  rating_scale: number;
  questions: ReviewQuestion[];
  include_self: boolean;
  include_peer: boolean;
  due_on: string | null;
  launched_at: string | null;
  closed_at: string | null;
  created_at: string;
  counts?: { total: number; submitted: number };
}

export interface ReviewDTO {
  id: string;
  cycle_id: string;
  subject_staff_id: string;
  subject_name: string | null;
  subject_user_id: string | null;
  /** Null when hidden from this viewer (peer reviews shown to their subject). */
  reviewer_user_id: string | null;
  reviewer_name: string | null;
  kind: ReviewKind;
  status: "pending" | "submitted";
  answers: Record<string, string>;
  rating: number | null;
  submitted_at: string | null;
}

export interface ReviewAccessContext {
  viewerUserId: string;
  viewerIsAdmin: boolean;
  cycleStatus: CycleStatus;
  /** Staff ids for whom the viewer is the manager-reviewer in this cycle. */
  managesSubjects: ReadonlySet<string>;
}

export type ReviewAccess = "full" | "anonymous" | "none";

/**
 * Review visibility ("participants + admins"). Pure; unit-tested.
 *  - owners/admins: everything
 *  - the reviewer: their own review (any status)
 *  - the subject's manager-reviewer: the subject's submitted self review
 *  - the subject: submitted manager/self reviews about them once the cycle is closed;
 *    peer reviews only anonymously (reviewer hidden)
 *  - anyone else (incl. other managers, peers of peers): nothing
 */
export function reviewAccess(r: Pick<ReviewDTO, "kind" | "status" | "subject_staff_id" | "subject_user_id" | "reviewer_user_id">, ctx: ReviewAccessContext): ReviewAccess {
  if (ctx.viewerIsAdmin) return "full";
  if (r.reviewer_user_id && r.reviewer_user_id === ctx.viewerUserId) return "full";
  if (r.status !== "submitted") return "none";
  if (r.kind === "self" && ctx.managesSubjects.has(r.subject_staff_id)) return "full";
  if (r.subject_user_id && r.subject_user_id === ctx.viewerUserId && ctx.cycleStatus === "closed") return r.kind === "peer" ? "anonymous" : "full";
  return "none";
}

/* ---------- goals ---------- */

export interface GoalDTO {
  id: string;
  staff_id: string | null;
  staff_name: string | null;
  owner_user_id: string | null;
  parent_id: string | null;
  cycle_id: string | null;
  kind: GoalKind;
  title: string;
  description: string | null;
  start_value: number | null;
  target_value: number | null;
  current_value: number | null;
  unit: string | null;
  progress: number;
  status: GoalStatus;
  due_on: string | null;
  updated_at: string;
  key_results?: GoalDTO[];
}

/** Progress % from start/target/current when measurable, else the manual value. Clamped 0..100. Pure. */
export function goalProgress(g: Pick<GoalDTO, "start_value" | "target_value" | "current_value" | "progress">): number {
  const { start_value: s, target_value: t, current_value: c } = g;
  if (t !== null && c !== null && t !== (s ?? 0)) {
    const base = s ?? 0;
    return Math.max(0, Math.min(100, Math.round(((c - base) / (t - base)) * 100)));
  }
  return Math.max(0, Math.min(100, Math.round(g.progress)));
}

/** Objective progress = mean of its key results (when it has any). Pure. */
export function rollupProgress(krs: ReadonlyArray<Pick<GoalDTO, "start_value" | "target_value" | "current_value" | "progress">>, own: number): number {
  if (!krs.length) return own;
  return Math.round(krs.reduce((a, k) => a + goalProgress(k), 0) / krs.length);
}

/* ---------- 1:1s ---------- */

export interface OneOnOneDTO {
  id: string;
  manager_user_id: string;
  manager_name: string | null;
  report_user_id: string;
  report_name: string | null;
  staff_id: string | null;
  held_on: string;
  title: string | null;
  agenda: string | null;
  notes: string | null;
  action_items: Array<{ text: string; done: boolean }>;
  updated_at: string;
}

/** 1:1 notes are private to the two participants (plus owners/admins). Pure. */
export function canViewOneOnOne(n: Pick<OneOnOneDTO, "manager_user_id" | "report_user_id">, viewer: { userId: string; isAdmin: boolean }): boolean {
  return viewer.isAdmin || n.manager_user_id === viewer.userId || n.report_user_id === viewer.userId;
}

/* ---------- employee documents ---------- */

export interface EmployeeDocDTO {
  id: string;
  staff_id: string;
  kind: EmployeeDocKind;
  title: string;
  attachment_id: string;
  file_name: string | null;
  size_bytes: number | null;
  employee_visible: boolean;
  expires_on: string | null;
  created_at: string;
}
