"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  TrendingUp, Users, Eye, Bot, ListTodo, Clock, DollarSign,
  Briefcase, Zap, Loader2, ChevronRight, Sparkles, Send,
} from "lucide-react";
import { InfoTooltip } from "@/components/ui/info-tooltip";
import { ErrorState, Loading } from "@/components/ui/feedback";
import { aiErrorText } from "@/lib/llm/error-text";

const NO_ANSWER = "No answer came back. Please try again.";

type Analytics = {
  totalLeads: number;
  totalSites: number;
  activeAgents: number;
  totalAgents: number;
  productionTasks: number;
  productionDone: number;
  strategies: number;
  automations: number;
  automationRuns: number;
  agentRuns: number;
  chatTasks: number;
  chatTasksDone: number;
  warning?: string;
  weeklyLeads: number[];
  weeklyProduction: number[];
  weeklyAgentRuns: number[];
  hoursAutomated: number;
  dollarsSaved: number;
  recentActivity: { kind: string; label: string; created_at: string }[];
};

function MiniBarChart({ data, color = "#f97316" }: { data: number[]; color?: string }) {
  const max = Math.max(...data, 1);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const today = new Date().getDay();
  const labels = Array.from({ length: 7 }, (_, i) => days[(today - 6 + i + 7) % 7]);

  return (
    <div className="mt-4">
      <div className="flex items-end gap-1.5 h-24" role="img" aria-label={data.map((v, i) => `${labels[i]} ${v}`).join(", ")}>
        {data.map((v, i) => (
          <div key={i} className="flex-1 flex flex-col items-center gap-1">
            <div
              className="w-full rounded-sm transition-all duration-500"
              style={{ height: `${(v / max) * 80}px`, minHeight: v > 0 ? "4px" : "2px", background: color, opacity: v === 0 ? 0.2 : 1 }}
            />
          </div>
        ))}
      </div>
      <div className="flex gap-1.5 mt-1" aria-hidden>
        {labels.map(d => (
          <div key={d} className="flex-1 text-center text-[9px] text-muted-foreground">{d}</div>
        ))}
      </div>
    </div>
  );
}

function AreaChart({ data, color = "#f97316" }: { data: number[]; color?: string }) {
  const max = Math.max(...data, 1);
  const w = 320, h = 80;
  const pts = data.map((v, i) => {
    const x = data.length > 1 ? (i / (data.length - 1)) * w : w / 2;
    const y = h - (v / max) * (h - 8);
    return `${x},${y}`;
  });
  const polyline = pts.join(" ");
  const area = `0,${h} ${polyline} ${w},${h}`;
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const today = new Date().getDay();
  const labels = Array.from({ length: 7 }, (_, i) => days[(today - 6 + i + 7) % 7]);

  return (
    <div className="mt-4">
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" preserveAspectRatio="none" style={{ height: 96 }} role="img" aria-label={data.map((v, i) => `${labels[i]} ${v}`).join(", ")}>
        <defs>
          <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.3" />
            <stop offset="100%" stopColor={color} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <polygon points={area} fill="url(#areaGrad)" />
        <polyline points={polyline} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <div className="flex mt-1" aria-hidden>
        {labels.map(d => (
          <div key={d} className="flex-1 text-center text-[9px] text-muted-foreground">{d}</div>
        ))}
      </div>
    </div>
  );
}

const ACTIVITY_LABELS: Record<string, string> = {
  production: "Production",
  strategy: "Strategy",
  agent_run: "Agent run",
};

export default function AnalyticsPage() {
  const [stats, setStats] = useState<Analytics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/analytics")
      .then(r => r.json())
      .then(d => {
        if (d.error) setError("Could not load analytics.");
        else setStats(d);
        setLoading(false);
      })
      .catch(() => { setError("Could not load analytics."); setLoading(false); });
  }, []);

  if (loading || error || !stats) {
    return (
      <div className="h-full overflow-y-auto px-4 py-5 sm:px-6 sm:py-7 lg:px-8 lg:py-8">
        <div className="mx-auto w-full max-w-5xl space-y-6">
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Analytics</h1>
          {loading ? <Loading label="Loading analytics…" /> : <ErrorState message={error ?? "Could not load analytics."} onRetry={() => window.location.reload()} />}
        </div>
      </div>
    );
  }

  const completionRate = stats.productionTasks > 0
    ? Math.round((stats.productionDone / stats.productionTasks) * 100)
    : 0;

  const statCards = [
    { label: "Site Leads", value: stats.totalLeads, icon: Users, href: "/build", hint: "From AI Studio sites" },
    { label: "Live Sites", value: stats.totalSites, icon: Eye, href: "/build", hint: "Published sites" },
    { label: "Active Agents", value: stats.activeAgents, icon: Bot, href: "/agents", hint: `${stats.totalAgents} deployed total` },
    { label: "Production Tasks", value: stats.productionTasks, icon: ListTodo, href: "/production", hint: `${stats.productionDone} completed` },
  ];

  return (
    <div className="h-full overflow-y-auto overflow-x-hidden px-4 py-5 sm:px-6 sm:py-7 lg:px-8 lg:py-8">
      <div className="mx-auto w-full max-w-5xl space-y-6">
        <div>
          <h1 className="text-xl font-semibold tracking-tight sm:text-2xl flex items-center gap-2">
            Analytics
            <InfoTooltip text="See your business metrics at a glance. Use the AI consultant below to ask questions about your data." />
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Live numbers from your sites, agents, production board and automations.
          </p>
          {stats.warning && (
            <p className="mt-2 text-xs text-amber-600">{stats.warning}</p>
          )}
        </div>

        {/* Stat grid */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {statCards.map(({ label, value, icon: Icon, href, hint }) => (
            <Link key={label} href={href} className="rounded-xl border border-border bg-card p-4 hover:border-primary/30 transition-colors block">
              <div className="flex items-center justify-between mb-3">
                <Icon className="h-4 w-4 text-primary" />
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
              </div>
              <div className="text-2xl font-bold">{value}</div>
              <div className="text-xs text-muted-foreground mt-0.5">{label}</div>
              <div className="text-[10px] text-muted-foreground/70 mt-1">{hint}</div>
            </Link>
          ))}
        </div>

        {/* Secondary stats */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {[
            { label: "Strategies", value: stats.strategies, icon: Briefcase, href: "/strategy" },
            { label: "Automations", value: stats.automations, icon: Zap, href: "/automations" },
            { label: "Agent Runs", value: stats.agentRuns, icon: Bot, href: "/agents" },
            { label: "Chat Tasks", value: `${stats.chatTasksDone}/${stats.chatTasks}`, icon: ListTodo, href: "/tasks" },
          ].map(({ label, value, icon: Icon, href }) => (
            <Link key={label} href={href} className="rounded-lg border border-border/60 bg-card/50 px-3 py-2.5 flex items-center gap-2 hover:bg-card transition-colors">
              <Icon className="h-3.5 w-3.5 text-primary shrink-0" />
              <div>
                <div className="text-sm font-semibold">{value}</div>
                <div className="text-[10px] text-muted-foreground">{label}</div>
              </div>
            </Link>
          ))}
        </div>

        {/* ROI cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-border bg-card p-5">
            <div className="flex items-center gap-2 mb-1">
              <div className="h-8 w-8 rounded-lg bg-primary/15 flex items-center justify-center">
                <Clock className="h-4 w-4 text-primary" />
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Time saved (estimate)</div>
                <div className="text-2xl font-bold">{stats.hoursAutomated} hours</div>
              </div>
            </div>
            <p className="text-sm text-muted-foreground mt-2">
              Based on {stats.agentRuns} agent runs, {stats.automationRuns} automation runs,{" "}
              {stats.productionTasks} production tasks and {stats.strategies} strategies.
            </p>
            {stats.automationRuns > 0 && (
              <div className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-green-700 bg-green-50 dark:bg-green-950 dark:text-green-400 rounded-full px-2.5 py-1">
                <TrendingUp className="h-3 w-3" /> {stats.automationRuns} automation runs total
              </div>
            )}
          </div>

          <div className="rounded-xl border border-border bg-card p-5">
            <div className="flex items-center gap-2 mb-1">
              <div className="h-8 w-8 rounded-lg bg-green-500/15 flex items-center justify-center">
                <DollarSign className="h-4 w-4 text-green-600" />
              </div>
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">Money saved (estimate)</div>
                <div className="text-2xl font-bold">${stats.dollarsSaved.toLocaleString()}</div>
              </div>
            </div>
            <p className="text-sm text-muted-foreground mt-2">
              A rough guide: each hour saved is counted at $45.
            </p>
            {stats.productionTasks > 0 && (
              <div className="mt-3 inline-flex items-center gap-1 text-xs font-medium text-primary bg-primary/10 rounded-full px-2.5 py-1">
                <TrendingUp className="h-3 w-3" /> {completionRate}% production completion rate
              </div>
            )}
          </div>
        </div>

        {/* Charts */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-border bg-card p-5">
            <div className="text-sm font-medium mb-1">Weekly Lead Acquisition</div>
            <div className="text-xs text-muted-foreground">Leads from AI Studio sites — last 7 days</div>
            {stats.weeklyLeads.some(v => v > 0) ? (
              <MiniBarChart data={stats.weeklyLeads} color="hsl(25 95% 53%)" />
            ) : (
              <p className="text-xs text-muted-foreground mt-6 py-8 text-center border border-dashed border-border rounded-lg">
                No leads yet. Publish a site in AI Studio to start capturing leads.
              </p>
            )}
          </div>
          <div className="rounded-xl border border-border bg-card p-5">
            <div className="text-sm font-medium mb-1">Weekly Agent Activity</div>
            <div className="text-xs text-muted-foreground">Agent runs per day — last 7 days</div>
            {stats.weeklyAgentRuns.some(v => v > 0) ? (
              <AreaChart data={stats.weeklyAgentRuns} color="hsl(220 70% 50%)" />
            ) : (
              <p className="text-xs text-muted-foreground mt-6 py-8 text-center border border-dashed border-border rounded-lg">
                No agent runs yet. Set up an automation with Deploy Agent.
              </p>
            )}
          </div>
        </div>

        {/* Production trend */}
        <div className="rounded-xl border border-border bg-card p-5">
          <div className="text-sm font-medium mb-1">Production Tasks Created</div>
          <div className="text-xs text-muted-foreground">New tasks added to the board — last 7 days</div>
          {stats.weeklyProduction.some(v => v > 0) ? (
            <MiniBarChart data={stats.weeklyProduction} color="hsl(142 60% 40%)" />
          ) : (
            <p className="text-xs text-muted-foreground mt-6 py-8 text-center border border-dashed border-border rounded-lg">
              No production tasks yet. Push tasks from Strategy Hub or add cards on the Production board.
            </p>
          )}
        </div>

        {/* Recent activity */}
        {stats.recentActivity.length > 0 && (
          <div className="rounded-xl border border-border bg-card p-5 space-y-3">
            <h2 className="text-sm font-semibold">Recent activity</h2>
            <div className="space-y-2">
              {stats.recentActivity.map((a, i) => (
                <div key={i} className="flex items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[10px] font-medium rounded-full px-2 py-0.5 bg-secondary shrink-0">
                      {ACTIVITY_LABELS[a.kind] ?? a.kind}
                    </span>
                    <span className="truncate text-muted-foreground">{a.label}</span>
                  </div>
                  <span className="text-[10px] text-muted-foreground shrink-0">
                    {new Date(a.created_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* AI Consultant Panel */}
        <ConsultantPanel />
      </div>
    </div>
  );
}

function ConsultantPanel() {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [loading, setLoading] = useState(false);

  const suggestions = [
    "Where did my lead conversion drop off this week?",
    "Which agent is performing best?",
    "What tasks are most overdue?",
    "Summarize my business health this month",
    "What automation should I set up next?",
    "How many hours has AI saved me?",
    "Which strategy goals are falling behind?",
    "What should I focus on tomorrow?"
  ];

  async function askQuestion(q: string) {
    if (!q.trim()) return;
    setQuestion(q);
    setAnswer("");
    setLoading(true);

    try {
      const res = await fetch("/api/analytics/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q }),
      });

      if (!res.ok) {
        setAnswer(await aiErrorText(res, NO_ANSWER));
        return;
      }

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      if (!reader) return;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;

        const text = decoder.decode(value);
        const lines = text.split("\n\n");
        for (const line of lines) {
          if (line.startsWith("data: ")) {
            const dataStr = line.slice(6);
            if (dataStr === "[DONE]") {
              setLoading(false);
              break;
            }
            try {
              const data = JSON.parse(dataStr);
              if (data.chunk) {
                setAnswer((prev) => prev + data.chunk);
              }
            } catch {
              // Ignore parse errors on chunks
            }
          }
        }
      }
    } catch (err) {
      console.error(err);
      setAnswer(NO_ANSWER);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="mt-8 rounded-xl border border-border bg-card shadow-sm overflow-hidden flex flex-col">
      <div className="bg-gradient-to-r from-orange-500/10 to-transparent px-6 py-4 border-b border-border">
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-orange-500" />
          <div>
            <h2 className="text-base font-semibold">AI Business Consultant</h2>
            <p className="text-xs text-muted-foreground">Ask anything about your business metrics</p>
          </div>
        </div>
      </div>
      
      <div className="p-6 flex flex-col gap-6">
        <div className="flex flex-wrap gap-2">
          {suggestions.map((s, i) => (
            <button type="button" 
              key={i}
              onClick={() => askQuestion(s)}
              className="min-h-11 rounded-full border border-border bg-secondary/50 px-3 py-1.5 text-start text-xs text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground sm:min-h-0"
            >
              {s}
            </button>
          ))}
        </div>

        <form 
          onSubmit={(e) => { e.preventDefault(); askQuestion(question); }} 
          className="relative flex items-center"
        >
          <input aria-label="Question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about your business"
            className="w-full rounded-lg border border-input bg-background py-3 pl-4 pr-12 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary shadow-sm"
          />
          <button aria-label="Send" 
            type="submit" 
            disabled={!question.trim() || loading}
            className="absolute right-2 p-1.5 rounded-md text-muted-foreground hover:text-primary hover:bg-secondary/80 disabled:opacity-50 transition-colors"
          >
            <Send className="h-5 w-5" aria-hidden />
          </button>
        </form>

        {(answer || loading) && (
          <div className="rounded-lg bg-secondary/30 p-4 border border-border" aria-live="polite" aria-busy={loading}>
            {answer ? (
              <div className="text-sm prose prose-sm dark:prose-invert max-w-none whitespace-pre-wrap">
                {answer}
              </div>
            ) : (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Analyzing your metrics...
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
