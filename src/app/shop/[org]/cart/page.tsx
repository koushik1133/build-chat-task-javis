import { ShopI18n } from "@/components/shop/shop-i18n";
import { CartView } from "@/components/shop/cart-view";

type Props = { params: Promise<{ org: string }>; searchParams: Promise<{ lang?: string | string[] }> };

export default async function CartPage({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  return (
    <ShopI18n org={org} lang={sp.lang}>
      <CartView />
    </ShopI18n>
  );
}
