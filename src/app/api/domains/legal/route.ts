import { NextResponse } from "next/server";
import { query, transaction, withRetry } from "@/lib/dsql";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { complete } from "@/lib/llm";
import { llmNotConfiguredResponse } from "@/lib/llm-response";
import { parseModelJson } from "@/lib/model-json";

/** One entry may cover a week or a month of work, but not more hours than a month has. */
const MAX_ENTRY_HOURS = 744;

/** A number typed in a form or sent as one; anything else is NaN (Number() reads a blank as 0). */
function numberFrom(v: unknown): number {
  if (typeof v === "number") return v;
  return typeof v === "string" && v.trim() ? Number(v) : Number.NaN;
}

function billingEntries(raw: unknown): unknown[] {
  try {
    const parsed: unknown = JSON.parse(typeof raw === "string" && raw ? raw : "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function GET(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "knowledge", edit: false });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const action = searchParams.get("action");

  if (action === "cases") {
    try {
      const cases = await query(
        `SELECT * FROM legal_cases WHERE user_id = $1 ORDER BY created_at DESC`,
        [scope.dataId]
      );
      return NextResponse.json({ cases });
    } catch (e) {
      console.error(e);
      return NextResponse.json({ cases: [] });
    }
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}

export async function POST(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "knowledge", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const rawBody = await req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  const body = rawBody;
  const { action } = body;
  const text = (v: unknown, max = 8000) => (typeof v === "string" ? v.slice(0, max) : "");

  try {
    if (action === "create_case") {
      const { case_name, client_name, case_type } = body;
      

      const newCase = await query(
        `INSERT INTO legal_cases (user_id, case_name, client_name, case_type) VALUES ($1, $2, $3, $4) RETURNING *`,
        [scope.dataId, case_name, client_name, case_type]
      );
      return NextResponse.json({ case: newCase[0] });
    }

    if (action === "analyze_contract") {
      const { focus_areas } = body;
      const contract_text = text(body.contract_text);
      const prompt = `Analyze this contract text: "${contract_text}". Focus areas: ${focus_areas || 'General'}. Return JSON with { "key_clauses": [""], "risks": [""], "red_flags": [""], "recommendations": [""] }`;
      
      const response = await complete(scope.dataId, [{ role: "user", content: prompt }]);
      const analysis = parseModelJson(response);
      if (!analysis) {
        return NextResponse.json({ error: "The model returned an unreadable response. Please try again." }, { status: 502 });
      }
      return NextResponse.json({ analysis });
    }

    if (action === "research_legal_topic") {
      const { jurisdiction } = body;
      const searchQuery = text(body.query);
      const prompt = `Provide a legal research summary for: "${searchQuery}" in jurisdiction: "${jurisdiction || 'General'}". Include key points and caveats. Format as markdown.`;
      
      const research = await complete(scope.dataId, [{ role: "user", content: prompt }]);
      return NextResponse.json({ research });
    }

    if (action === "generate_timeline") {
      const { case_name } = body;
      const events = JSON.stringify(body.events ?? []).slice(0, 8000);
      const prompt = `Organize and annotate this legal timeline for case "${case_name}": ${events}. Return markdown formatted timeline with professional analysis of the sequence of events.`;
      
      const timeline = await complete(scope.dataId, [{ role: "user", content: prompt }]);
      return NextResponse.json({ timeline });
    }

    if (action === "log_billing") {
      const { case_id, description } = body;
      const hours = numberFrom(body.hours);
      const rate = numberFrom(body.rate);
      if (!(hours > 0 && hours <= MAX_ENTRY_HOURS)) {
        return NextResponse.json({ error: `Enter the hours as a number above 0 and up to ${MAX_ENTRY_HOURS}.` }, { status: 400 });
      }
      if (!(Number.isFinite(rate) && rate >= 0)) {
        return NextResponse.json({ error: "Enter the rate as a number, 0 or more." }, { status: 400 });
      }
      const entry = { id: crypto.randomUUID(), hours, rate, description, date: new Date().toISOString() };

      // The case is locked while its list is read and written back, so two people logging at once keep both entries.
      const out: { saved: Record<string, unknown> | null } = { saved: null };
      await withRetry(() =>
        transaction(async (c) => {
          out.saved = null;
          const current = await c.query(`SELECT billing_log FROM legal_cases WHERE id = $1 AND user_id = $2 FOR UPDATE`, [case_id, scope.dataId]);
          if (current.rows.length === 0) return;
          const log = [...billingEntries(current.rows[0].billing_log), entry];
          const saved = await c.query(`UPDATE legal_cases SET billing_log = $1 WHERE id = $2 AND user_id = $3 RETURNING *`, [JSON.stringify(log), case_id, scope.dataId]);
          out.saved = saved.rows[0] ?? null;
        })
      );
      if (!out.saved) return NextResponse.json({ error: "Case not found" }, { status: 404 });
      return NextResponse.json({ updated_case: out.saved });
    }

    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (err) {
    const notConfigured = llmNotConfiguredResponse(err);
    if (notConfigured) return notConfigured;
    console.error("[domains/legal] POST error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
