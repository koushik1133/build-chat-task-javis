import type { I18nBundle } from "@/lib/i18n/public";
import type { PublicPostingDTO } from "@/lib/recruiting/types";

/** "USD 50,000 – 60,000 / year" in the visitor's language and number format; null when no salary is published. */
export function salaryText({ t, fmt, currency }: I18nBundle, p: Pick<PublicPostingDTO, "salary_min_minor" | "salary_max_minor" | "salary_currency" | "salary_period">): string | null {
  const code = p.salary_currency ?? currency;
  const money = (n: number) => fmt.money(n, code, { compactWhole: true });
  let salary: string;
  if (p.salary_min_minor != null && p.salary_max_minor != null) salary = t("public.careers.salaryRange", { min: money(p.salary_min_minor), max: money(p.salary_max_minor) });
  else if (p.salary_min_minor != null) salary = t("public.careers.salaryFrom", { amount: money(p.salary_min_minor) });
  else if (p.salary_max_minor != null) salary = t("public.careers.salaryUpTo", { amount: money(p.salary_max_minor) });
  else return null;
  switch (p.salary_period) {
    case "year":
      return t("public.careers.salaryPerYear", { salary });
    case "month":
      return t("public.careers.salaryPerMonth", { salary });
    case "hour":
      return t("public.careers.salaryPerHour", { salary });
    default:
      return salary;
  }
}
