import { ROUTES } from "@/lib/public-api/registry";
import { op, mustFind } from "@/lib/public-api/handler";
import { definitionOf, getAutomation, setEnabled, toAutomationDTO } from "@/lib/automations/store";
import { BOOKS_FORBIDDEN, booksBlocked } from "@/lib/automations/books-guard";
import { ApiError } from "@/lib/public-api/envelope";
import { hasScope } from "@/lib/public-api/scopes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = op(ROUTES.enableAutomation, async ({ principal, params }) => {
  const row = mustFind(await getAutomation(principal.dataId, params.id), "Automation");
  const can = (_area: "books", edit?: boolean) => hasScope(principal.scopes, edit ? "write:books" : "read:books");
  if (await booksBlocked(principal.dataId, definitionOf(row).steps, can)) throw new ApiError(403, "forbidden", BOOKS_FORBIDDEN.detail);
  return { data: toAutomationDTO(mustFind(await setEnabled(principal.dataId, params.id, true), "Automation")) };
});
