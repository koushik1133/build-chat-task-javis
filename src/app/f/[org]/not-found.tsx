import { getLayoutI18n } from "@/lib/i18n/document";

export default async function FormNotFound() {
  const { t } = await getLayoutI18n();
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-16 text-center sm:px-6">
      <h1 className="text-xl font-semibold">{t("public.forms.notFoundTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("public.forms.notFoundText")}</p>
    </main>
  );
}
