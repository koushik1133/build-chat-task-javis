import { ShopI18n } from "@/components/shop/shop-i18n";
import { CheckoutView } from "@/components/shop/checkout-view";

type Props = { params: Promise<{ org: string }>; searchParams: Promise<{ lang?: string | string[] }> };

export default async function CheckoutPage({ params, searchParams }: Props) {
  const [{ org }, sp] = await Promise.all([params, searchParams]);
  return (
    <ShopI18n org={org} lang={sp.lang}>
      <CheckoutView />
    </ShopI18n>
  );
}
