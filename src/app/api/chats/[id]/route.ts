import { NextResponse } from "next/server";
import { isUuid } from "@/lib/uuid";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { queryOne, query } from "@/lib/dsql";
import { getMessages, deleteMessages } from "@/lib/dynamodb";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  let scope;
  try {
    scope = await requireScope({ area: "knowledge", edit: false });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Verify ownership in Aurora DSQL
  const chat = await queryOne(
    "SELECT id, title FROM chats WHERE id = $1 AND user_id = $2",
    [id, scope.dataId]
  );
  if (!chat) return NextResponse.json({ error: "not found" }, { status: 404 });

  // Message bodies from DynamoDB
  const ddbMessages = await getMessages(id, 100).catch(() => []);
  const messages = ddbMessages.map((m) => ({
    id: m.msgId,
    role: m.role,
    content: m.content,
    created_at: m.createdAt,
  }));

  return NextResponse.json({ chat, messages });
}

export async function DELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  let scope;
  try {
    scope = await requireScope({ area: "knowledge", edit: true });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ error: "not found" }, { status: 404 });

  // The messages carry no owner of their own, so they may only go once the chat is known to belong to this workspace.
  const chat = await queryOne("SELECT id FROM chats WHERE id = $1 AND user_id = $2", [id, scope.dataId]);
  if (!chat) return NextResponse.json({ error: "not found" }, { status: 404 });
  await deleteMessages(id).catch(() => {});
  await query("DELETE FROM chats WHERE id = $1 AND user_id = $2", [id, scope.dataId]);

  return NextResponse.json({ ok: true });
}
