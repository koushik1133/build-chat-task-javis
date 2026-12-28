import Link from "next/link";
import { SIGN_UP } from "@/components/landing/content";
import { handsTo, receivesFrom, serviceBySlug, type Service } from "./services";

export function Trial({ className }: { className?: string }) {
  return <Link href={SIGN_UP} className={`kh-cta ${className ?? ""}`}>Start free trial</Link>;
}

export function PageHead({ title, lead, back }: { title: string; lead: string; back?: { href: string; label: string } }) {
  return (
    <header className="kh-wrap pb-12 pt-12 sm:pt-16">
      {back && <Link href={back.href} className="inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4">{back.label}</Link>}
      <h1 className="max-w-[680px] text-4xl font-semibold sm:text-6xl">{title}</h1>
      <p className="mt-6 max-w-[560px] text-lg text-[color:var(--ink-soft)]">{lead}</p>
    </header>
  );
}

export function ServiceLink({ service }: { service: Service }) {
  return (
    <Link href={`/services/${service.slug}`} className="block h-full rounded-2xl bg-[color:var(--sheet)] p-6 transition-transform duration-300 [transition-timing-function:var(--curve)] hover:-translate-y-1 motion-reduce:transform-none">
      <span className="block text-sm text-[color:var(--ink-soft)]">{service.worry}</span>
      <span className="mt-3 block text-xl font-semibold">{service.name}</span>
      <span className="mt-1 block text-base">{service.promise}</span>
    </Link>
  );
}

/** What a service receives and what it passes on, both as sentences. */
export function Handover({ slug }: { slug: string }) {
  const rows = (title: string, items: { slug: string; what: string }[], empty: string) => (
    <div>
      <h3 className="text-xl font-semibold">{title}</h3>
      {items.length === 0 ? <p className="mt-4 text-base text-[color:var(--ink-soft)]">{empty}</p> : (
        <ul className="mt-4 space-y-2">
          {items.map((i) => {
            const t = serviceBySlug(i.slug);
            return t ? (
              <li key={i.slug}>
                <Link href={`/services/${t.slug}`} className="flex min-h-14 flex-col justify-center rounded-xl border border-[color:var(--line)] px-4 py-3 transition-colors duration-300 hover:bg-[color:var(--sheet)]">
                  <span className="text-base font-medium">{i.what}</span>
                  <span className="text-sm text-[color:var(--ink-soft)]">{t.name}</span>
                </Link>
              </li>
            ) : null;
          })}
        </ul>
      )}
    </div>
  );
  return (
    <div className="grid gap-8 md:grid-cols-2">
      {rows("What it receives", receivesFrom(slug).map((l) => ({ slug: l.from, what: l.what })), "This is often where the story starts.")}
      {rows("What it hands on", handsTo(slug).map((l) => ({ slug: l.to, what: l.what })), "This is where the story arrives.")}
    </div>
  );
}

export function FinalCall({ title, lead }: { title: string; lead: string }) {
  return (
    <section className="kh-wrap pb-24 pt-12">
      <div className="rounded-3xl bg-[color:var(--lake-wash)] p-6 sm:p-12">
        <h2 className="max-w-[680px] text-3xl font-semibold sm:text-5xl">{title}</h2>
        <p className="mt-4 max-w-[560px] text-lg text-[color:var(--ink-soft)]">{lead}</p>
        <div className="mt-8 flex flex-col gap-4 sm:flex-row sm:items-center">
          <Trial />
          <Link href="/contact" className="flex min-h-12 items-center justify-center text-base font-semibold underline underline-offset-4">Ask a question</Link>
        </div>
      </div>
    </section>
  );
}
