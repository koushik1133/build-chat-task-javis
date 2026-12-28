import {
  createProduct,
  deleteProduct,
  getProduct,
  ProductInputSchema,
  updateProduct,
  type ProductDTO,
  type ProductInput,
  type ProductPatch,
} from "./products";
import { optionsProblem } from "./options.shared";
import { applyOptionPlan, OptionsError, OptionsSchema, planProductOptions, saveProductOptions, VariantsSchema, type VariantInput } from "./variants";
import { partialOf } from "@/lib/validation/partial";

/** Saving a product together with its options, as the product editor does. */

export const ProductSaveSchema = ProductInputSchema.extend({ options: OptionsSchema.optional(), variants: VariantsSchema.optional() }).strict();
export const ProductUpdateSchema = partialOf(ProductInputSchema).extend({ options: OptionsSchema.optional(), variants: VariantsSchema.optional() }).strict();

type WithOptions<T> = T & { options?: Array<{ name: string; values: string[] }>; variants?: VariantInput[] };

export async function createProductWithOptions(dataId: string, body: WithOptions<ProductInput>, actorId?: string | null): Promise<ProductDTO> {
  const { options, variants, ...input } = body;
  if (!options?.length) return createProduct(dataId, input, actorId);
  const problem = optionsProblem(options);
  if (problem) throw new OptionsError(problem);
  if (input.is_gift_card) throw new OptionsError("A gift card cannot have options.");
  // The product that groups the choices holds no stock and no barcode of its own.
  const parent = await createProduct(dataId, { ...input, track_stock: false, stock_on_hand: 0, barcode: null }, actorId);
  try {
    await saveProductOptions(dataId, parent.id, { options, variants, track_stock: input.track_stock }, actorId);
  } catch (err) {
    await deleteProduct(dataId, parent.id).catch((e) => console.error("[products] could not remove a product whose options were refused:", e));
    throw err;
  }
  return (await getProduct(dataId, parent.id))!;
}

export async function updateProductWithOptions(dataId: string, id: string, body: WithOptions<ProductPatch>, actorId?: string | null): Promise<ProductDTO> {
  const { options, variants, ...patch } = body;
  if (options === undefined) return updateProduct(dataId, id, patch);
  const existing = await getProduct(dataId, id);
  if (!existing) throw new OptionsError("Product not found");
  // Removing options from a product that never had any changes nothing.
  if (options.length === 0 && !existing.options) return updateProduct(dataId, id, patch);
  const plan = await planProductOptions(
    dataId,
    id,
    { options, variants, track_stock: options.length > 0 ? patch.track_stock : undefined },
    { name: patch.name, unit_price_minor: patch.unit_price_minor, cost_minor: patch.cost_minor }
  );
  await applyOptionPlan(dataId, plan, actorId);
  const rest: ProductPatch = { ...patch };
  if (options.length > 0) {
    delete rest.barcode;
    delete rest.track_stock;
  }
  return updateProduct(dataId, id, rest);
}
