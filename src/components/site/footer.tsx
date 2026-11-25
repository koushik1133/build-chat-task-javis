import Link from "next/link";
import { BrandMark } from "@/components/landing/liquid-logo";
import { GROUPS, INDUSTRIES, SERVICES } from "./services";

const COMPANY = [["/how-it-connects", "How it connects"], ["/pricing", "Pricing"], ["/integrations", "Connections"], ["/switch", "Moving over"], ["/security", "Security"], ["/contact", "Contact"]] as const;

export function SiteFooter() {
  return (
    <footer className="border-t border-[color:var(--line)]">
      <div className="kh-wrap grid gap-10 py-12 sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <Link href="/" className="flex min-h-11 items-center gap-2 text-base font-semibold"><BrandMark /> KernelHub</Link>
          <p className="mt-2 text-sm text-[color:var(--ink-soft)]">From first hello to paid, in one place.</p>
        </div>
        <nav aria-label="Services" className="lg:col-span-2">
          <p className="text-sm font-semibold">Services</p>
          <div className="mt-2 hidden gap-x-6 sm:grid sm:grid-cols-2">
            {GROUPS.map((g) => (
              <div key={g.id} className="mb-4">
                <p className="text-xs font-semibold text-[color:var(--thread-ink)]">{g.name}</p>
                <ul>{SERVICES.filter((x) => x.group === g.id).map((x) => <li key={x.slug}><Link href={`/services/${x.slug}`} className="inline-flex min-h-8 items-center text-sm underline-offset-4 hover:underline">{x.name}</Link></li>)}</ul>
              </div>
            ))}
          </div>
          <Link href="/services" className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">See all services</Link>
        </nav>
        <nav aria-label="By business">
          <p className="text-sm font-semibold">By business</p>
          <ul className="mt-2 grid grid-cols-2 gap-x-4 sm:block">{INDUSTRIES.map((i) => <li key={i.slug}><Link href={`/for/${i.slug}`} className="inline-flex min-h-8 items-center text-sm underline-offset-4 hover:underline">{i.name}</Link></li>)}</ul>
        </nav>
        <nav aria-label="Company">
          <p className="text-sm font-semibold">KernelHub</p>
          <ul className="mt-2 grid grid-cols-2 gap-x-4 sm:block">{COMPANY.map(([h, l]) => <li key={h}><Link href={h} className="inline-flex min-h-8 items-center text-sm underline-offset-4 hover:underline">{l}</Link></li>)}</ul>
        </nav>
      </div>
      <div className="kh-wrap flex flex-col gap-2 border-t border-[color:var(--line)] py-6 text-sm text-[color:var(--ink-soft)] sm:flex-row sm:justify-between">
        <p>&copy; {new Date().getFullYear()} KernelHub</p>
        <nav aria-label="Legal" className="flex gap-6">
          <Link href="/privacy" className="underline-offset-4 hover:underline">Privacy policy</Link>
          <Link href="/terms" className="underline-offset-4 hover:underline">Terms of service</Link>
        </nav>
      </div>
    </footer>
  );
}
