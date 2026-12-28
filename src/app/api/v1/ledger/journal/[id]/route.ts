import { getEntry } from "@/lib/ledger/journal";
import { ROUTES } from "@/lib/public-api/registry";
import { mustFind, op } from "@/lib/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = op(ROUTES.getJournalEntry, async ({ principal, params }) => ({ data: mustFind(await getEntry(principal.dataId, params.id), "Journal entry") }));
