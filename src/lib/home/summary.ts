import { query, queryOne } from "@/lib/dsql";
import { tableExists } from "@/lib/table-exists";
import type { Area } from "@/lib/auth/roles";
import { toOrgSettings } from "@/lib/org-settings";
import { toBillingSettings } from "@/lib/money/settings";
import { listFxRates } from "@/lib/money/fx";
import { isBusinessTypeId } from "@/lib/business-type";
import { readOrgSettingsRaw } from "@/lib/onboarding/status";
import { foldIncome, incomeSourcesFor, loadIncome } from "./income";
import { billsDueItems, bookingsTodayItems, dueBackItems, loadTodayBookings, lowStockItems, newLeadItems, quotesWaitingItems, unpaidShopOrderItems, NEEDS_AREA, type NeedsCtx } from "./needs-you";
import { countUnreadInApp } from "@/lib/notifications/outbox";
import { peekBalance } from "@/lib/credits/ledger";
import { runCashflow } from "@/lib/optimize";
import { demoRowCount } from "@/lib/demo/seed";
import {
  dayRangeInTz,
  deltaLabel,
  formatMinor,
  monthWindowsInTz,
  pctDelta,
  sortNeedsYou,
  type AgentRunItem,
  type HomeSummary,
  type KpiTile,
  type NeedsYouItem,
  type TimelineItem,
} from "./kpis";
import { outstandingSql } from "@/lib/money/credits";

/**
 * One-round-trip aggregation for /home. Every section is guarded: a missing
 * table or failing query yields `null` for that section (or a skipped tile)
 * instead of failing the whole payload. No LLM calls here, and nothing is
 * written: Home only reads.
 *
 * The workspace settings row is read once, first; every section then runs at
 * the same time, and the database pool queues what it cannot start yet.
 */

export interface SummaryScope {
  dataId: string;
  /** Actor (member) id — enables "assigned to me" items. */
  userId?: string | null;
  can(area: Area, edit?: boolean): boolean;
}

type CountRow = { n: string | number | null };
const num = (r: CountRow | null | undefined) => Number(r?.n ?? 0);
/** pg returns TIMESTAMPTZ as Date; normalise to ISO strings for the payload. */
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));

/** Run `fn` on first use and hand every later caller the same answer (or the same failure). */
function once<T>(fn: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => (p ??= fn());
}

async function safe<T>(label: string, p: () => Promise<T>): Promise<T | null> {
  try {
    return await p();
  } catch (err) {
    console.warn(`[home/summary] ${label} failed:`, err instanceof Error ? err.message : err);
    return null;
  }
}

export async function buildHomeSummary(scope: SummaryScope, now = new Date()): Promise<HomeSummary> {
  const { dataId } = scope;
  const raw = await readOrgSettingsRaw(dataId);
  const settings = toOrgSettings(raw);
  const currency = settings.currency;
  const timezone = settings.timezone;
  const reporting = toBillingSettings(raw).reporting_currency ?? currency;
  const businessType = isBusinessTypeId(raw.business_type) ? raw.business_type : null;
  const mw = monthWindowsInTz(now, timezone);
  const day = dayRangeInTz(now, timezone);
  const nowIso = now.toISOString();
  const todayBookings = once(() => loadTodayBookings(dataId, day));

  const [kpis, needsYou, today, agents, cashflow, demoRows, empty] = await Promise.all([
    safe("kpis", () => buildKpis(scope, { currency, reporting, mw, day, nowIso, locale: settings.locale, todayBookings })),
    scope.can("agents") || scope.can("helpdesk") || scope.can("billing") || scope.can("crm") || scope.can("leads") || scope.can("calendar")
      ? safe("needsYou", () => buildNeedsYou(scope, nowIso, currency, { day, timezone, locale: settings.locale, todayBookings }))
      : Promise.resolve(null),
    scope.can("calendar") || scope.can("tasks") ? safe("today", () => buildToday(scope, day, todayBookings)) : Promise.resolve(null),
    scope.can("agents") ? safe("agents", () => buildAgents(dataId)) : Promise.resolve(null),
    scope.can("billing") || scope.can("reports")
      ? safe("cashflow", async () => {
          const fc = await runCashflow(dataId, { weeks: 8, now });
          return { currency: fc.currency, points: fc.weeks.map((w) => ({ weekStart: w.weekStart, balance: w.balance })) };
        })
      : Promise.resolve(null),
    safe("demo", () => demoRowCount(dataId)),
    safe("empty", () => isWorkspaceEmpty(dataId)),
  ]);

  return {
    generatedAt: nowIso,
    timezone,
    currency,
    kpis,
    needsYou,
    today,
    agents,
    cashflow,
    demo: { active: (demoRows ?? 0) > 0, rows: demoRows ?? 0 },
    empty: empty ?? false,
    businessType,
  };
}

/** Tables whose rows mean the business has started: contacts, quotes, bookings and tickets, but also invoices, shop orders, till sales and donations. */
const EMPTY_CHECK_TABLES = ["crm_contacts", "quotes", "bookings", "tickets", "invoices", "orders", "pos_sales", "fund_donations"] as const;

export async function isWorkspaceEmpty(dataId: string): Promise<boolean> {
  // A table that does not exist yet (a module that was never migrated) has no rows.
  const present = (await Promise.all(EMPTY_CHECK_TABLES.map(async (t) => ((await tableExists(t)) ? t : null)))).filter((t) => t !== null);
  if (present.length === 0) return true;
  try {
    const r = await queryOne<{ used: boolean }>(`SELECT (${present.map((t) => `EXISTS (SELECT 1 FROM ${t} WHERE user_id = $1)`).join(" OR ")}) AS used`, [dataId]);
    return !r?.used;
  } catch {
    // One table that cannot be read must not hide what the others hold.
    const counts = await Promise.all(present.map((t) => queryOne<CountRow>(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = $1`, [dataId]).catch(() => null)));
    return counts.reduce((sum, r) => sum + num(r), 0) === 0;
  }
}

interface KpiCtx {
  currency: string;
  /** Currency the money tiles convert into. */
  reporting: string;
  todayBookings: ReturnType<typeof once<Awaited<ReturnType<typeof loadTodayBookings>>>>;
  locale: string;
  mw: ReturnType<typeof monthWindowsInTz>;
  day: { start: Date; end: Date };
  nowIso: string;
}

async function buildKpis(scope: SummaryScope, ctx: KpiCtx): Promise<KpiTile[]> {
  const { dataId } = scope;
  const tiles: Array<Promise<KpiTile | null>> = [];
  const tile = (area: Area, label: string, fn: () => Promise<KpiTile | null>) => {
    if (!scope.can(area)) return;
    tiles.push(safe(`kpi ${label}`, fn));
  };

  const moneyTile = (label: string, fn: () => Promise<KpiTile | null>) => {
    if (!scope.can("billing") && !scope.can("pos")) return;
    tiles.push(safe(`kpi ${label}`, fn));
  };
  // Revenue and today's takings share one read: invoice payments, till sales (net of refunds) and donations.
  const incomeOnce = once(async () => {
    const rows = await loadIncome(
      dataId,
      { thisStart: ctx.mw.thisStart, lastStart: ctx.mw.lastStart, nextStart: ctx.mw.nextStart, dayStart: ctx.day.start, dayEnd: ctx.day.end },
      incomeSourcesFor((a) => scope.can(a))
    );
    const { reporting } = ctx;
    const rates = rows.some((r) => r.currency.toUpperCase() !== reporting.toUpperCase()) ? await listFxRates(dataId).catch(() => []) : [];
    return { totals: foldIncome(rows, reporting, rates), reporting };
  });

  moneyTile("revenue", async () => {
    const { totals, reporting } = await incomeOnce();
    const delta = pctDelta(totals.thisMonth, totals.lastMonth);
    const missing = totals.unconverted > 0 ? " · some currencies lack an FX rate" : "";
    return {
      key: "revenue", label: "Revenue this month", value: formatMinor(totals.thisMonth, reporting, ctx.locale),
      hint: `${delta === null ? "nothing last month to compare" : deltaLabel(delta)}${missing}`,
      deltaPct: delta, tone: delta === null || delta >= 0 ? "good" : "bad", href: scope.can("billing") ? "/billing" : "/pos",
    };
  });

  moneyTile("takings today", async () => {
    const { totals, reporting } = await incomeOnce();
    // Only worth a tile for a business that takes money over the counter or has taken some today.
    if (totals.today === 0 && totals.bySource.pos === 0) return null;
    return {
      key: "takings", label: "Takings today", value: formatMinor(totals.today, reporting, ctx.locale),
      hint: totals.today === 0 ? "Nothing taken yet today" : "Till sales, payments and gifts, net of refunds",
      tone: "neutral", href: scope.can("pos") ? "/pos" : "/billing",
    };
  });

  tile("billing", "open quotes", async () => {
    const r = await queryOne<{ n: string | number; total: string | number }>(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total_minor), 0) AS total FROM quotes WHERE user_id = $1 AND status IN ('draft', 'sent', 'viewed')`,
      [dataId]
    );
    const n = Number(r?.n ?? 0);
    return { key: "quotes", label: "Open quotes", value: formatMinor(Number(r?.total ?? 0), ctx.currency, ctx.locale), hint: `${n} quote${n === 1 ? "" : "s"} awaiting a decision`, tone: "neutral", href: "/billing" };
  });

  tile("calendar", "bookings", async () => {
    const n = Number((await ctx.todayBookings())[0]?.total ?? 0);
    return { key: "bookings", label: "Bookings today", value: String(n), hint: n === 0 ? "Nothing scheduled" : "confirmed", tone: "neutral", href: "/calendar" };
  });

  tile("helpdesk", "tickets", async () => {
    if (!(await tableExists("tickets"))) return null;
    const r = await queryOne<{ open: string | number; risk: string | number }>(
      `SELECT COUNT(*) FILTER (WHERE status IN ('open', 'pending')) AS open,
              COUNT(*) FILTER (WHERE status IN ('open', 'pending') AND (breached_first_response OR breached_resolution
                     OR (first_responded_at IS NULL AND first_response_due_at IS NOT NULL AND first_response_due_at < $2::timestamptz + INTERVAL '1 hour')
                     OR (resolved_at IS NULL AND resolution_due_at IS NOT NULL AND resolution_due_at < $2::timestamptz + INTERVAL '4 hours'))) AS risk
         FROM tickets WHERE user_id = $1`,
      [dataId, ctx.nowIso]
    );
    const risk = Number(r?.risk ?? 0);
    return { key: "tickets", label: "Open tickets", value: String(Number(r?.open ?? 0)), hint: risk > 0 ? `${risk} close to late` : "Replies on time", tone: risk > 0 ? "warn" : "good", href: "/helpdesk" };
  });

  tile("tasks", "tasks", async () => {
    const t = await queryOne<{ n: string | number; overdue: string | number }>(
      `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE due_at IS NOT NULL AND due_at < $2) AS overdue FROM tasks WHERE user_id = $1 AND done = FALSE`,
      [dataId, ctx.nowIso]
    ).catch(() => null);
    const overdue = Number(t?.overdue ?? 0);
    return { key: "tasks", label: "Open tasks", value: String(num(t)), hint: overdue > 0 ? `${overdue} task${overdue === 1 ? "" : "s"} overdue` : "Nothing overdue", tone: overdue > 0 ? "warn" : "neutral", href: "/tasks?overdue=1" };
  });

  tile("messaging", "inbox", async () => {
    if (!(await tableExists("notification_outbox"))) return null;
    const n = await countUnreadInApp(dataId, scope.userId ?? "");
    return { key: "inbox", label: "Unread notifications", value: String(n), hint: n > 0 ? "in your inbox" : "All caught up", tone: "neutral", href: "/settings/notifications" };
  });

  tile("settings", "credits", async () => {
    if (!(await tableExists("ai_credit_accounts"))) return null;
    const bal = await peekBalance(dataId);
    return { key: "credits", label: "AI credits", value: new Intl.NumberFormat(ctx.locale).format(bal), hint: bal < 500 ? "Running low" : "available", tone: bal < 500 ? "warn" : "neutral", href: "/settings/ai" };
  });

  const out = await Promise.all(tiles);
  return out.filter((t): t is KpiTile => t !== null);
}

async function buildNeedsYou(scope: SummaryScope, nowIso: string, currency: string, extra: Pick<NeedsCtx, "day" | "timezone" | "locale" | "todayBookings">): Promise<NeedsYouItem[]> {
  const { dataId } = scope;
  const items: NeedsYouItem[] = [];
  const jobs: Array<Promise<unknown>> = [];
  const nctx: NeedsCtx = { dataId, nowIso, currency, ...extra };
  const addKind = (kind: keyof typeof NEEDS_AREA, build: (c: NeedsCtx) => Promise<NeedsYouItem[]>) => {
    if (!scope.can(NEEDS_AREA[kind])) return;
    jobs.push(safe(kind, async () => { items.push(...(await build(nctx))); }));
  };
  addKind("lead", newLeadItems);
  addKind("low_stock", lowStockItems);
  addKind("bill", billsDueItems);
  addKind("booking", bookingsTodayItems);
  addKind("shop_order", unpaidShopOrderItems);
  addKind("due_back", dueBackItems);
  addKind("quote", quotesWaitingItems);

  if (scope.can("agents")) {
    jobs.push(safe("approvals", async () => {
      const rows = await query<{ id: string; tool_name: string; preview: string | null; created_at: string }>(
        `SELECT id, tool_name, preview, created_at FROM approvals WHERE user_id = $1 AND status = 'pending' ORDER BY created_at ASC LIMIT 5`,
        [dataId]
      );
      for (const r of rows) items.push({ kind: "approval", id: r.id, title: `Approve: ${r.tool_name}`, detail: (r.preview ?? "").slice(0, 120) || "An agent is waiting for your decision", href: "/approvals", rank: 0 });
    }));
  }
  if (scope.can("helpdesk")) {
    jobs.push(safe("sla", async () => {
      if (!(await tableExists("tickets"))) return;
      const rows = await query<{ id: string; number: number; subject: string; priority: string }>(
        `SELECT id, number, subject, priority FROM tickets WHERE user_id = $1 AND status IN ('open', 'pending') AND (breached_first_response OR breached_resolution)
          ORDER BY CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, created_at ASC LIMIT 5`,
        [dataId]
      );
      for (const r of rows) items.push({ kind: "sla", id: r.id, title: `Reply overdue · #${r.number}`, detail: r.subject, href: `/helpdesk?ticket=${encodeURIComponent(r.id)}`, rank: 1 });
    }));
  }
  if (scope.can("billing")) {
    jobs.push(safe("overdue invoices", async () => {
      const rows = await query<{ id: string; number: string; outstanding: string | number; due_at: string; currency: string }>(
        `SELECT id, number, ${outstandingSql()} AS outstanding, due_at, currency FROM invoices WHERE user_id = $1 AND status IN ('sent', 'partially_paid', 'overdue') AND due_at IS NOT NULL AND due_at < $2 AND ${outstandingSql()} > 0
          ORDER BY due_at ASC LIMIT 5`,
        [dataId, nowIso]
      );
      for (const r of rows) {
        const owed = Number(r.outstanding);
        const days = Math.max(1, Math.floor((Date.parse(nowIso) - Date.parse(iso(r.due_at))) / 86_400_000));
        items.push({ kind: "invoice", id: r.id, title: `Invoice ${r.number} overdue`, detail: `${formatMinor(owed, r.currency || currency)} · ${days} day${days === 1 ? "" : "s"} late`, href: `/billing?invoice=${encodeURIComponent(r.id)}`, rank: 2 });
      }
    }));
  }
  if (scope.can("crm")) {
    jobs.push(safe("stalled deals", async () => {
      // Mirrors the stalled-deal playbook detector (read-only, no LLM).
      const rows = await query<{ id: string; full_name: string; company: string | null; deal_value: string | null }>(
        `SELECT id, full_name, company, deal_value FROM crm_contacts
          WHERE user_id = $1 AND lifecycle IN ('lead', 'prospect')
            AND (last_contact IS NULL OR last_contact < NOW() - INTERVAL '7 days')
            AND created_at < NOW() - INTERVAL '7 days'
          ORDER BY deal_value DESC NULLS LAST, created_at ASC LIMIT 5`,
        [dataId]
      );
      for (const r of rows) items.push({ kind: "deal", id: r.id, title: `Stalled: ${r.full_name}`, detail: `${r.company ? r.company + " · " : ""}no touch in 7+ days`, href: `/crm/${encodeURIComponent(r.id)}`, rank: 3 });
    }));
  }
  if (scope.can("tasks") && scope.userId) {
    jobs.push(safe("my overdue tasks", async () => {
      const rows = await query<{ id: string; title: string; due_at: string; project_name: string | null }>(
        `SELECT t.id::text AS id, t.title, t.due_at, p.name AS project_name FROM tasks t LEFT JOIN projects p ON p.id = t.project_id
          WHERE t.user_id = $1 AND t.done = FALSE AND t.deleted_at IS NULL AND t.assignee_id = $2 AND t.due_at IS NOT NULL AND t.due_at < $3
          ORDER BY t.due_at ASC LIMIT 5`,
        [dataId, scope.userId, nowIso]
      ).catch(() => []);
      for (const r of rows) {
        const days = Math.max(1, Math.floor((Date.parse(nowIso) - Date.parse(iso(r.due_at))) / 86_400_000));
        items.push({ kind: "task", id: r.id, title: `Overdue: ${r.title}`, detail: `${r.project_name ? r.project_name + " · " : ""}${days} day${days === 1 ? "" : "s"} late`, href: "/tasks?mine=1", rank: 2 });
      }
    }));
  }
  if (scope.can("tasks")) {
    jobs.push(safe("milestones due", async () => {
      if (!(await tableExists("project_milestones"))) return;
      const weekEnd = new Date(Date.parse(nowIso) + 7 * 86_400_000).toISOString().slice(0, 10);
      const rows = await query<{ id: string; name: string; due_on: string; project_id: string; project_name: string }>(
        `SELECT m.id, m.name, m.due_on::text AS due_on, m.project_id, p.name AS project_name FROM project_milestones m JOIN projects p ON p.id = m.project_id
          WHERE m.user_id = $1 AND m.status = 'open' AND m.due_on IS NOT NULL AND m.due_on <= $2 AND p.archived_at IS NULL AND p.status IN ('planning', 'active')
          ORDER BY m.due_on ASC LIMIT 5`,
        [dataId, weekEnd]
      );
      for (const r of rows) {
        const late = r.due_on < nowIso.slice(0, 10);
        items.push({ kind: "milestone", id: r.id, title: `${late ? "Milestone overdue" : "Milestone due"}: ${r.name}`, detail: `${r.project_name} · ${late ? "was due" : "due"} ${r.due_on}`, href: `/projects/${encodeURIComponent(r.project_id)}`, rank: late ? 2 : 4 });
      }
    }));
  }
  await Promise.all(jobs);
  return sortNeedsYou(items).slice(0, 12);
}

async function buildToday(scope: SummaryScope, day: { start: Date; end: Date }, todayBookings: KpiCtx["todayBookings"]): Promise<TimelineItem[]> {
  const { dataId } = scope;
  const items: TimelineItem[] = [];
  const jobs: Array<Promise<unknown>> = [];
  if (scope.can("calendar")) {
    jobs.push(safe("today bookings", async () => {
      for (const r of (await todayBookings()).slice(0, 20)) {
        const mins = Math.round((Date.parse(iso(r.ends_at)) - Date.parse(iso(r.starts_at))) / 60_000);
        items.push({ kind: "booking", id: r.id, title: r.type_name ? `${r.type_name} · ${r.name}` : r.name, at: iso(r.starts_at), detail: `${mins} min${r.notes ? " · " + r.notes.slice(0, 80) : ""}`, href: "/calendar" });
      }
    }));
  }
  if (scope.can("tasks")) {
    jobs.push(safe("today tasks", async () => {
      const rows = await query<{ id: string; title: string }>(`SELECT id, title FROM tasks WHERE user_id = $1 AND done = FALSE ORDER BY created_at DESC LIMIT 6`, [dataId]);
      for (const r of rows) items.push({ kind: "task", id: String(r.id), title: r.title, at: null, href: "/tasks" });
      if (await tableExists("records")) {
        const due = await query<{ id: string; title: string; due_at: string; type_slug: string | null }>(
          `SELECT r.id, r.title, r.due_at, t.slug AS type_slug FROM records r LEFT JOIN record_types t ON t.id = r.type_id
            WHERE r.user_id = $1 AND r.deleted_at IS NULL AND r.due_at >= $2 AND r.due_at < $3 ORDER BY r.due_at ASC LIMIT 10`,
          [dataId, day.start.toISOString(), day.end.toISOString()]
        );
        for (const r of due) items.push({ kind: "task", id: r.id, title: r.title, at: iso(r.due_at), detail: "due today", href: r.type_slug ? `/r/${r.type_slug}` : "/r" });
      }
    }));
  }
  await Promise.all(jobs);
  return items.sort((a, b) => (a.at ?? "9").localeCompare(b.at ?? "9"));
}

async function buildAgents(dataId: string): Promise<AgentRunItem[]> {
  const rows = await query<{ id: string; status: string | null; created_at: string; agent: string | null }>(
    `SELECT r.id, r.status, r.created_at, a.name AS agent FROM agent_runs r LEFT JOIN agents a ON a.id = r.agent_id
      WHERE r.user_id = $1 ORDER BY r.created_at DESC LIMIT 6`,
    [dataId]
  );
  return rows.map((r) => ({ id: String(r.id), agent: r.agent ?? "Agent", status: r.status ?? "done", createdAt: iso(r.created_at), href: `/agents?run=${encodeURIComponent(String(r.id))}` }));
}
