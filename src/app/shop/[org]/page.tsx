import { ShopI18n } from "@/components/shop/shop-i18n";
import { ShopCatalogView } from "@/components/shop/catalog-view";

type Props = { params: Promise<{ org: string }>; searchParams: Promise<{ lang?: string | string[] }> };

/** Storefront catalog — resolves the shop's locale, then hands off to the client view. */
export default async function ShopCatalogPage({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  return (
    <ShopI18n org={org} lang={sp.lang}>
      <ShopCatalogView />
    </ShopI18n>
  );
}
