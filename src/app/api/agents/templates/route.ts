import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { queryOne } from "@/lib/dsql";
import { completeJson } from "@/lib/llm";
import { llmNotConfiguredResponse } from "@/lib/llm-response";
import { getAgentTemplate, AGENT_TEMPLATES } from "@/lib/agent-templates";

export async function GET() {
  return NextResponse.json({ templates: AGENT_TEMPLATES });
}

export async function POST(req: Request) {
  let scope;
  try { scope = await requireScope({ area: "agents", edit: true }); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const rawBody = await req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  const { template_id, system_prompt, type = "system" } = rawBody;
  const template = template_id ? getAgentTemplate(template_id) : null;

  const profile = await queryOne<{ company_name: string; industry: string; product_desc: string }>(
    `SELECT company_name, industry, product_desc FROM business_profile WHERE user_id = $1`,
    [scope.dataId]
  ).catch(() => null);

  const biz = profile
    ? `Company: ${profile.company_name}, Industry: ${profile.industry}. ${profile.product_desc ?? ""}`
    : "A small business using KernelHub.";

  const basePrompt = system_prompt?.trim() || template?.system_prompt || "";

  if (type === "tasks") {
    const suggestions = template?.example_tasks ?? [
      "Daily brief for my business",
      "Top priorities for today",
      "Weekly summary and next steps",
    ];
    return NextResponse.json({ suggestions });
  }

  let result: { suggestions: string[] } | null = null;
  try {
    result = await completeJson<{ suggestions: string[] }>(
    scope.dataId,
    [
      {
        role: "system",
        content: "You generate alternative AI agent system prompts. Return exactly 3 variants as JSON.",
      },
      {
        role: "user",
        content: `Business context: ${biz}
Agent type: ${template?.name ?? "General Agent"}
Current system prompt:
${basePrompt}

Generate 3 improved alternative system prompts (each 2-4 sentences, specific to this business).`,
      },
    ],
    `{ "suggestions": string[] }`
    );
  } catch (err) {
    const notConfigured = llmNotConfiguredResponse(err);
    if (notConfigured) return notConfigured;
    console.error("[agents/templates] suggestion generation failed:", err);
    result = null;
  }

  const suggestions = result?.suggestions?.filter(Boolean).slice(0, 3);
  if (suggestions?.length) {
    return NextResponse.json({ suggestions });
  }

  return NextResponse.json({
    suggestions: [
      basePrompt,
      `${basePrompt}\n\nTailor every response to ${profile?.company_name ?? "the user's business"} in ${profile?.industry ?? "their industry"}.`,
      `You are a ${template?.name ?? "business"} agent for ${profile?.company_name ?? "this company"}. Be concise, use bullet points, and end with one recommended next action.`,
    ],
  });
}
