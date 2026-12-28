import { z } from "zod";
import { addItems, AddItemsSchema, cancelTab, fireNext, getTab, mergeTabs, moveTab, presentBill, splitTab, SplitSchema, unsplitTab, updateTab, UpdateTabSchema, voidItem, VoidSchema } from "@/lib/restaurant/tabs";
import { actorOf, ok, parseBody, staffRoute } from "@/lib/restaurant/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type P = { id: string };

export const GET = staffRoute<P>("tab", "view", async (_req, scope, { id }) => {
  const tab = await getTab(scope.dataId, id);
  return tab ? ok({ tab }) : ok({ error: "not_found" }, 404);
});

const Tables = z.array(z.string().min(1).max(100)).min(1).max(8);
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), order: AddItemsSchema }).strict(),
  z.object({ action: z.literal("fire"), all: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("void"), void: VoidSchema }).strict(),
  z.object({ action: z.literal("update"), update: UpdateTabSchema }).strict(),
  z.object({ action: z.literal("move"), table_ids: Tables, join: z.boolean().optional(), force: z.boolean().optional() }).strict(),
  z.object({ action: z.literal("merge"), into: z.string().min(1).max(100) }).strict(),
  z.object({ action: z.literal("bill") }).strict(),
  z.object({ action: z.literal("split"), split: SplitSchema }).strict(),
  z.object({ action: z.literal("unsplit") }).strict(),
  z.object({ action: z.literal("cancel") }).strict(),
]);

/** POST — one change to a tab. */
export const POST = staffRoute<P>("tab.change", "floor", async (req, scope, { id }) => {
  const body = await parseBody(req, Body, 64_000);
  if (!body.ok) return body.res;
  const b = body.data;
  switch (b.action) {
    case "add":
      return ok({ tab: await addItems(scope.dataId, scope.userId, id, b.order) });
    case "fire":
      return ok(await fireNext(scope.dataId, id, b.all === true));
    case "void":
      return ok({ tab: await voidItem(scope.dataId, actorOf(scope, req), id, b.void) });
    case "update":
      return ok({ tab: await updateTab(scope.dataId, id, b.update) });
    case "move":
      return ok({ tab: await moveTab(scope.dataId, id, b.table_ids, { add: b.join, force: b.force }) });
    case "merge":
      return ok({ tab: await mergeTabs(scope.dataId, id, b.into, scope.userId) });
    case "bill":
      return ok({ tab: await presentBill(scope.dataId, id) });
    case "split":
      return ok({ tab: await splitTab(scope.dataId, id, b.split) });
    case "unsplit":
      return ok({ tab: await unsplitTab(scope.dataId, id) });
    case "cancel":
      return ok({ tab: await cancelTab(scope.dataId, id, scope.userId) });
  }
});
