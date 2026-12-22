import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { llmNotConfiguredResponse } from "@/lib/llm-response";
import { RESUME_ANALYSIS_SYS } from "@/lib/build-prompts";
import { pdfText, PdfTextError } from "@/lib/pdf-text";
import { rateLimitAsync } from "@/lib/request-limits";
import { askJson } from "@/lib/studio/ai";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_BYTES = 5 * 1024 * 1024; // 5MB

type ResumeProfile = {
  name?: string;
  role?: string;
  shortBio?: string;
  skills?: string[];
  projects?: { title: string; desc: string }[];
  experience?: { company: string; role: string; years: string }[];
  suggestedThemes?: string[];
  themeReason?: string;
};

export async function POST(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "sites", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!(await rateLimitAsync(`studio:resume:${scope.dataId}`, 20, 60 * 60 * 1000)).allowed) {
    return NextResponse.json({ error: "Many files were read in the last hour. Try again later." }, { status: 429 });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "expected multipart form" }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "missing file" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "file too large (max 5MB)" }, { status: 413 });
  }
  if (!/pdf$/i.test(file.type) && !file.name.toLowerCase().endsWith(".pdf")) {
    return NextResponse.json({ error: "PDF only" }, { status: 400 });
  }

  const buf = Buffer.from(await file.arrayBuffer());

  let text = "";
  try {
    text = (await pdfText(buf, { maxBytes: MAX_BYTES, maxPages: 50 })).trim();
  } catch (err) {
    if (err instanceof PdfTextError && err.code !== "parse_failed") {
      return NextResponse.json({ error: "this PDF is too large or too complex to read" }, { status: err.code === "busy" ? 503 : 422 });
    }
    console.error("[resume] failed to read PDF:", err);
    return NextResponse.json({ error: "Failed to read PDF" }, { status: 500 });
  }

  if (!text || text.length < 80) {
    return NextResponse.json(
      { error: "couldn't extract enough text from this PDF" },
      { status: 422 }
    );
  }

  // Cap to keep prompts cheap.
  const trimmed = text.slice(0, 12000);

  let profile: ResumeProfile | null = null;
  try {
    profile = await askJson<ResumeProfile>(
    scope.dataId,
    [
      { role: "system", content: RESUME_ANALYSIS_SYS },
      { role: "user", content: trimmed },
    ],
    `{"name":string,"role":string,"shortBio":string,"skills":string[],"projects":[{"title":string,"desc":string}],"experience":[{"company":string,"role":string,"years":string}],"suggestedThemes":string[],"themeReason":string}`
  );
  } catch (err) {
    const notConfigured = llmNotConfiguredResponse(err);
    if (notConfigured) return notConfigured;
    console.error("[resume] LLM analysis failed:", err);
    return NextResponse.json({ error: "couldn't analyze resume" }, { status: 502 });
  }

  if (!profile) {
    return NextResponse.json({ error: "couldn't analyze resume" }, { status: 502 });
  }

  return NextResponse.json({ profile });
}
