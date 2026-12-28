import { PropertyNotFound } from "@/components/property/public-shell";
import { getLayoutI18n } from "@/lib/i18n/document";

export default async function NotFound() {
  const { t } = await getLayoutI18n();
  return <PropertyNotFound title={t("public.home.notFoundTitle")} text={t("public.home.notFoundText")} />;
}
