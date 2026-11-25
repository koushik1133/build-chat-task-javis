import { NextResponse } from "next/server";
import { requireUser } from "@/lib/supabase/server";
import { scopeErrorResponse } from "@/lib/auth/scope";
import { query, queryOne } from "@/lib/dsql";
import { updateInBatches } from "@/lib/db/batch";

export async function GET() {
  let user;
  try { ({ user } = await requireUser()); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const notifications = await query(
    `SELECT id, title, body, read, created_at FROM notifications
     WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30`,
    [user.id]
  ).catch(() => []);

  const unread = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM notifications WHERE user_id = $1 AND read = false`,
    [user.id]
  ).catch(() => ({ count: "0" }));

  return NextResponse.json({ notifications, unread: parseInt(unread?.count ?? "0", 10) });
}

export async function PATCH(req: Request) {
  let user;
  try { ({ user } = await requireUser()); }
  catch (err) { return scopeErrorResponse(err) ?? NextResponse.json({ error: "unauthorized" }, { status: 401 }); }

  const rawBody = await req.json().catch(() => null);
  if (!rawBody || typeof rawBody !== "object") return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  const { ids, all } = rawBody;

  if (all) {
    await updateInBatches("notifications", "read = true", "user_id = $1 AND read IS NOT TRUE", [user.id]);
  } else if (Array.isArray(ids) && ids.length > 0) {
    const idList = ids.slice(0, 200).map(String);
    await query(`UPDATE notifications SET read = true WHERE id = ANY($1) AND user_id = $2`, [idList, user.id]);
  }

  return NextResponse.json({ ok: true });
}
