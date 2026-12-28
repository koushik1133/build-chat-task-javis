import { CalendarX } from "lucide-react";
import { getLayoutI18n } from "@/lib/i18n/document";

export default async function EventNotFound() {
  const { t } = await getLayoutI18n();
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center px-4 py-16 text-center">
      <CalendarX className="h-10 w-10 text-muted-foreground" aria-hidden />
      <h1 className="mt-4 text-xl font-semibold">{t("public.events.notFoundTitle")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{t("public.events.notFoundText")}</p>
    </div>
  );
}
