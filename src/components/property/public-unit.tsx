import Link from "next/link";
import { Home } from "lucide-react";
import type { I18nBundle } from "@/lib/i18n/public";
import type { PublicUnit } from "@/lib/property/public";

/* eslint-disable @next/next/no-img-element -- photos are served by our own route, which may redirect to signed storage URLs */

export function unitFacts(u: PublicUnit, t: I18nBundle["t"]): string[] {
  return [u.city, u.bedrooms > 0 ? t("public.home.bedrooms", { n: u.bedrooms }) : null, u.bathrooms > 0 ? t("public.home.bathrooms", { n: u.bathrooms }) : null, u.size_sqm ? t("public.home.size", { n: u.size_sqm }) : null].filter((x): x is string => Boolean(x));
}

/** Card grid of units; `price` is the line under the name. */
export function UnitGrid({ units, base, t, price }: { units: PublicUnit[]; base: string; t: I18nBundle["t"]; price: (u: PublicUnit) => string }) {
  return (
    <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {units.map((u) => (
        <li key={u.slug}>
          <Link href={`${base}/${encodeURIComponent(u.slug)}`} className="group flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card transition-colors hover:border-foreground/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {u.photos[0] ? <img src={u.photos[0]} alt="" loading="lazy" className="aspect-[3/2] w-full object-cover" /> : <div aria-hidden className="flex aspect-[3/2] w-full items-center justify-center bg-secondary"><Home className="h-8 w-8 text-muted-foreground" /></div>}
            <div className="flex flex-1 flex-col gap-1 p-4">
              <h2 className="font-semibold group-hover:underline"><bdi>{u.property_name}</bdi>, <bdi>{u.name}</bdi></h2>
              <p className="font-medium">{price(u)}</p>
              <p className="text-sm text-muted-foreground">{unitFacts(u, t).join(" · ")}</p>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function UnitPhotos({ unit }: { unit: PublicUnit }) {
  if (unit.photos.length === 0) return null;
  return (
    <ul className="grid gap-2 sm:grid-cols-3">
      {unit.photos.map((src, i) => <li key={src} className={i === 0 ? "sm:col-span-2 sm:row-span-2" : ""}><img src={src} alt={`${unit.property_name}, ${unit.name} (${i + 1})`} loading={i === 0 ? "eager" : "lazy"} className="aspect-[3/2] h-full w-full rounded-lg object-cover" /></li>)}
    </ul>
  );
}

export function UnitAbout({ unit, t }: { unit: PublicUnit; t: I18nBundle["t"] }) {
  return (
    <>
      {unit.description && <p dir="auto" className="whitespace-pre-wrap text-sm leading-relaxed">{unit.description}</p>}
      {unit.amenities.length > 0 && (
        <section aria-labelledby="amen-h">
          <h2 id="amen-h" className="mb-2 font-semibold">{t("public.home.amenities")}</h2>
          <ul className="flex flex-wrap gap-2 text-sm">{unit.amenities.map((a) => <li key={a} className="rounded-full border border-border px-3 py-1"><bdi>{a}</bdi></li>)}</ul>
        </section>
      )}
    </>
  );
}
