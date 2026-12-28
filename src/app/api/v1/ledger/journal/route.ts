import { listEntries } from "@/lib/ledger/journal";
import { ROUTES } from "@/lib/public-api/registry";
import { op } from "@/lib/public-api/handler";
import { encodeCursor } from "@/lib/public-api/pagination";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Keyset on the entry number (the cursor carries it in its id slot). */
export const GET = op(ROUTES.listJournalEntries, async ({ principal, query, list }) => {
  const before = list.cursor ? Number(list.cursor.id) : null;
  const rows = await listEntries(principal.dataId, {
    status: query.status ?? null, source_kind: query.source_kind ?? null, account_id: query.account_id ?? null, from: query.from ?? null, to: query.to ?? null,
    before: before && Number.isInteger(before) ? before : null, limit: list.limit + 1,
  });
  const data = rows.slice(0, list.limit);
  const last = data[data.length - 1];
  return { data, meta: { next_cursor: rows.length > list.limit && last ? encodeCursor({ created_at: last.created_at, id: String(last.number) }) : null } };
});
