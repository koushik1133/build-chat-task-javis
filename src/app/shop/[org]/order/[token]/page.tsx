import { ShopI18n, resolveShop } from "@/components/shop/shop-i18n";
import { OrderStatusView } from "@/components/shop/order-view";
import { resolveOrderToken } from "@/lib/storefront/orders";

type Props = { params: Promise<{ org: string; token: string }>; searchParams: Promise<{ lang?: string | string[] }> };

/** Order status — addressed to the buyer, so their saved language wins over the org default. */
export default async function OrderStatusPage({ params, searchParams }: Props) {
  const [{ org, token }, sp] = await Promise.all([params, searchParams]);
  const pub = await resolveShop(org);
  const order = pub ? await resolveOrderToken(pub.dataId, token).catch(() => null) : null;
  return (
    <ShopI18n org={org} lang={sp.lang} contactId={order?.contact_id ?? null}>
      <OrderStatusView />
    </ShopI18n>
  );
}
