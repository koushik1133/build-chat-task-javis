"use client";

import { useState } from "react";
import { Lightbulb, Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/feedback";
import { cn } from "@/lib/utils";
import { reviewSite, suggestFeatures, type Issue, type Suggestion } from "./api";

/** Advice that points at a screen is shown as text; anything else can be asked for in the chat. */
const byHand = (fix: string) => /\bunder (details|sections|design)\b|in your workspace/i.test(fix);

/** Ideas and a plain-English check, run only when asked for so opening a site costs nothing. */
export function AiExtras({ siteId, busy, onApply, legacy }: { siteId: string; busy: boolean; onApply: (instruction: string) => void; legacy?: boolean }) {
  const [running, setRunning] = useState<"ideas" | "review" | null>(null);
  const [error, setError] = useState("");
  const [ideas, setIdeas] = useState<Suggestion[] | null>(null);
  const [issues, setIssues] = useState<Issue[] | null>(null);

  async function run(kind: "ideas" | "review") {
    setRunning(kind);
    setError("");
    try {
      if (kind === "ideas") setIdeas(await suggestFeatures(siteId));
      else setIssues(await reviewSite(siteId));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRunning(null);
    }
  }

  return (
    <div className="space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" touch disabled={running !== null} onClick={() => void run("ideas")}>
          {running === "ideas" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Lightbulb className="h-3.5 w-3.5" aria-hidden />}
          Suggest ideas
        </Button>
        <Button type="button" size="sm" variant="outline" touch disabled={running !== null} onClick={() => void run("review")}>
          {running === "review" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <ShieldCheck className="h-3.5 w-3.5" aria-hidden />}
          Check for problems
        </Button>
      </div>
      {error && <Banner tone="error" className="mb-0">{error}</Banner>}
      {ideas && (
        <ul className="space-y-1.5" aria-label="Suggested additions">
          {!ideas.length && <li className="text-xs text-muted-foreground">No ideas this time.</li>}
          {ideas.map((idea) => (
            <li key={idea.title} className="rounded-lg border border-border bg-background p-2.5">
              <p className="text-sm font-medium">{idea.title}</p>
              <p className="text-xs text-muted-foreground">{idea.why}</p>
              <Button type="button" size="sm" variant="outline" touch className="mt-1.5" disabled={busy} onClick={() => onApply(`Add a "${idea.title}" section. ${idea.why}`.slice(0, 800))}>
                Add it
              </Button>
            </li>
          ))}
        </ul>
      )}
      {issues && (
        <ul className="space-y-1.5" aria-label="Problems found">
          {!issues.length && (
            <li className="text-xs text-muted-foreground" role="status">
              No obvious problems found.
            </li>
          )}
          {issues.map((issue, i) => (
            <li
              key={i}
              className={cn("rounded-lg border p-2.5", issue.severity === "high" ? "border-destructive/50" : issue.severity === "medium" ? "border-amber-500/50" : "border-border")}
            >
              <p className="text-sm font-medium">
                <span className="me-1 text-xs uppercase text-muted-foreground">{issue.severity}</span>
                {issue.title}
              </p>
              <p className="text-xs text-muted-foreground">{issue.explain}</p>
              {!legacy && byHand(issue.fix) ? (
                <p className="mt-1 text-xs">{issue.fix}</p>
              ) : (
                <Button type="button" size="sm" variant="outline" touch className="mt-1.5" disabled={busy} onClick={() => onApply((legacy ? `Fix this issue: ${issue.title}. ${issue.fix}` : issue.fix).slice(0, 800))}>
                  Fix it
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
