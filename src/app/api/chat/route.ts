import { NextResponse } from "next/server";
import { z } from "zod";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { searchChunks } from "@/lib/pinecone";
import { streamChat, completeJson, type ChatMessage } from "@/lib/llm";
import { assertAiAllowed } from "@/lib/llm/limits";
import { llmErrorResponse } from "@/lib/llm-response";
import { SYSTEM_BASE, buildBusinessDnaBlock, buildContextBlock, TASK_EXTRACTOR_SYS } from "@/lib/prompts";
import type { BusinessContext } from "@/lib/strategy";
import { putMessage, getMessages } from "@/lib/dynamodb";
import { queryOne, query } from "@/lib/dsql";

export const runtime = "nodejs";
export const maxDuration = 60;

const Body = z.object({
  chatId: z.guid().nullable().optional(),
  message: z.string().min(1).max(8000),
});

export async function POST(req: Request) {
  let scope;
  try {
    scope = await requireScope({ area: "knowledge", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }
  const { message } = parsed.data;
  let chatId = parsed.data.chatId ?? null;

  // Checked before anything is saved, so a refused message leaves nothing behind.
  let budget: Awaited<ReturnType<typeof assertAiAllowed>>;
  try {
    budget = await assertAiAllowed(scope.dataId, "chat");
  } catch (e) {
    const refused = llmErrorResponse(e);
    if (refused) return refused;
    console.error("[chat] AI limit check error:", e);
    return NextResponse.json({ error: "Could not start the answer. Please try again." }, { status: 500 });
  }

  // 1. Ensure a chat metadata row in Aurora DSQL.
  if (chatId) {
    const owned = await queryOne<{ id: string }>(
      "SELECT id FROM chats WHERE id = $1 AND user_id = $2",
      [chatId, scope.dataId]
    ).catch(() => null);
    if (!owned) return NextResponse.json({ error: "chat not found" }, { status: 404 });
  } else {
    const title = message.slice(0, 60).replace(/\s+/g, " ").trim() || "New chat";
    const row = await queryOne<{ id: string }>(
      "INSERT INTO chats (user_id, title) VALUES ($1, $2) RETURNING id",
      [scope.dataId, title]
    ).catch((e) => {
      console.error("[chat] DSQL chat insert error:", e);
      return null;
    });
    if (!row) return NextResponse.json({ error: "failed to create chat" }, { status: 500 });
    chatId = row.id;
  }

  const now = new Date().toISOString();
  const userMsgId = crypto.randomUUID();
  const resolvedChatId = chatId as string;

  // 2. Persist the user turn in DynamoDB (high-throughput message store).
  //    Supabase retains the chat metadata row; DynamoDB owns the message bodies.
  await putMessage({
    msgId: userMsgId,
    chatId: resolvedChatId,
    userId: scope.dataId,
    role: "user",
    content: message,
    createdAt: now,
  }).catch((e) => {
    console.error("[chat] DynamoDB user message error:", e);
  });

  // 3. Pull history, RAG hits, and Business DNA in parallel.
  const [history, chunks, profile] = await Promise.all([
    getMessages(resolvedChatId, 10).catch(() => []),
    searchChunks(scope.dataId, message, 5).catch(() => []),
    queryOne<BusinessContext>(
      "SELECT company_name, industry, product_desc, target_market, stage, geography, challenge, revenue_range FROM business_profile WHERE user_id = $1",
      [scope.dataId]
    ).catch(() => null),
  ]);

  const context = buildContextBlock(chunks);
  const dna = buildBusinessDnaBlock(profile);
  const systemParts = [SYSTEM_BASE, dna, context].filter(Boolean);

  const messages: ChatMessage[] = [
    { role: "system", content: systemParts.join("\n\n") },
    ...history.map((m) => ({ role: m.role as "user" | "assistant", content: m.content })),
  ];

  // 4. Call Groq — return a clean JSON error instead of a raw 500 if it fails.
  let stream: Awaited<ReturnType<typeof streamChat>>;
  try {
    stream = await streamChat(scope.dataId, messages, { budget });
  } catch (e) {
    const mapped = llmErrorResponse(e);
    if (mapped) return mapped;
    const msg = (e as Error).message ?? "LLM call failed";
    console.error("[chat] streamChat error:", msg);
    return NextResponse.json({ error: msg }, { status: 502 });
  }

  // 5. Stream raw text chunks. Persist the full assistant turn at end-of-stream.
  const encoder = new TextEncoder();
  const finalChatId = resolvedChatId;
  const readable = new ReadableStream({
    async start(controller) {
      let full = "";
      try {
        for await (const delta of stream) {
          full += delta;
          controller.enqueue(encoder.encode(delta));
        }
      } catch (e) {
        controller.enqueue(encoder.encode(`\n\n[stream error: ${(e as Error).message}]`));
      } finally {
        if (full) {
          const assistantMsgId = crypto.randomUUID();
          const assistantAt = new Date().toISOString();
          // Persist assistant reply to DynamoDB
          await putMessage({
            msgId: assistantMsgId,
            chatId: finalChatId,
            userId: scope.dataId,
            role: "assistant",
            content: full,
            createdAt: assistantAt,
          });
          // Update chat updated_at in Aurora DSQL
          await query("UPDATE chats SET updated_at = $1 WHERE id = $2 AND user_id = $3", [assistantAt, finalChatId, scope.dataId]);
        }
        controller.close();

        // Fire-and-forget task extraction from the user's message.
        completeJson<{ tasks: string[] }>(
          scope.dataId,
          [
            { role: "system", content: TASK_EXTRACTOR_SYS },
            { role: "user", content: message },
          ],
          `{"tasks": string[] }`,
          { feature: "chat" }
        )
          .then(async (parsed) => {
            const tasks = (parsed?.tasks ?? []).filter((t) => t && t.length < 120);
            if (tasks.length === 0) return;
            // Insert extracted tasks into Aurora DSQL
            for (const title of tasks) {
              await query(
                "INSERT INTO tasks (user_id, chat_id, title) VALUES ($1, $2, $3)",
                [scope.dataId, finalChatId, title]
              );
            }
          })
          .catch(() => {});
      }
    },
  });

  return new Response(readable, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-cache",
      "X-Chat-Id": finalChatId,
    },
  });
}
