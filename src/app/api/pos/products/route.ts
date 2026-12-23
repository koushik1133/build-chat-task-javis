import { NextResponse, type NextRequest } from "next/server";
import { findByBarcode, posCategories, searchPosProducts } from "@/lib/pos/catalog";
import { posError, posScope, NO_STORE } from "@/lib/pos/http";
import { getRegister } from "@/lib/pos/registers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/pos/products?barcode=   exact barcode / SKU (scanner fast path) → { product } or 404
 * GET /api/pos/products?q=&category=&quick=1&register_id=   → { products, categories }
 * GET /api/pos/products?parent=   every choice of one product with options
 */
export async function GET(req: NextRequest) {
  try {
    const scope = await posScope(false);
    const sp = req.nextUrl.searchParams;
    const registerId = sp.get("register_id");
    const register = registerId ? await getRegister(scope.dataId, registerId) : null;
    const locationId = register?.location_id ?? null;
    const barcode = sp.get("barcode");
    if (barcode !== null) {
      const product = await findByBarcode(scope.dataId, barcode, locationId);
      if (!product) return NextResponse.json({ error: "not_found", detail: "No product with that barcode" }, { status: 404, headers: NO_STORE });
      return NextResponse.json({ product }, { headers: NO_STORE });
    }
    const [products, categories] = await Promise.all([
      searchPosProducts(scope.dataId, { q: sp.get("q"), category: sp.get("category"), quickOnly: sp.get("quick") === "1", parentId: sp.get("parent")?.slice(0, 100), locationId, limit: Number(sp.get("limit")) || 120 }),
      sp.get("categories") === "0" ? Promise.resolve([] as string[]) : posCategories(scope.dataId),
    ]);
    return NextResponse.json({ products, categories }, { headers: NO_STORE });
  } catch (err) {
    return posError(err, "pos.products.GET");
  }
}
