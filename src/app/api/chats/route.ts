import { NextResponse } from "next/server";
import { requireScope, scopeErrorResponse } from "@/lib/auth/scope";
import { listRecentChats } from "@/lib/nav/shell-server";

export async function GET() {
  let scope;
  try {
    scope = await requireScope({ area: "knowledge", edit: false });
  } catch (err) {
    return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const chats = await listRecentChats(scope.dataId);

  return NextResponse.json({ chats });
}
