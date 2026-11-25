import Link from "next/link";
import { notFound } from "next/navigation";
import { pageMeta } from "@/components/site/meta";
import { INDUSTRIES, SERVICES, groupName, serviceBySlug } from "@/components/site/services";
import { FinalCall, Handover, PageHead, Trial } from "@/components/site/ui";

export const dynamicParams = false;
export const generateStaticParams = () => SERVICES.map((x) => ({ slug: x.slug }));

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const s = serviceBySlug((await params).slug);
  return s ? pageMeta(s.name, `${s.worry} ${s.promise}`, `/services/${s.slug}`) : {};
}

export default async function ServicePage({ params }: { params: Promise<{ slug: string }> }) {
  const s = serviceBySlug((await params).slug);
  if (!s) notFound();
  const used = INDUSTRIES.filter((i) => i.services.includes(s.slug));
  const list = (items: string[]) => <ul className="mt-4 space-y-3 text-lg">{items.map((x) => <li key={x}>{x}</li>)}</ul>;
  return (
    <>
      <PageHead back={{ href: "/services", label: groupName(s.group) }} title={s.promise.replace(/\.$/, "")} lead={s.worry} />
      <div className="kh-wrap -mt-4 pb-12"><Trial /></div>
      <section className="kh-wrap grid gap-4 md:grid-cols-2" aria-label={s.name}>
        <div className="rounded-3xl bg-[color:var(--lake-wash)] p-6 sm:p-8"><h2 className="text-sm font-semibold text-[color:var(--lake)]">Your customer gets</h2>{list(s.customer)}</div>
        <div className="rounded-3xl bg-[color:var(--sheet)] p-6 sm:p-8"><h2 className="text-sm font-semibold text-[color:var(--thread-ink)]">You see</h2>{list(s.you)}</div>
      </section>
      <section className="kh-wrap py-16" aria-labelledby="does">
        <h2 id="does" className="text-3xl font-semibold">What {s.name.toLowerCase()} covers</h2>
        <ul className="mt-6 grid gap-x-8 sm:grid-cols-2">{s.does.map((d) => <li key={d} className="border-b border-[color:var(--line)] py-4 text-lg">{d}</li>)}</ul>
      </section>
      <section className="kh-wrap py-12" aria-labelledby="joins">
        <h2 id="joins" className="text-3xl font-semibold sm:text-5xl">How it joins the rest</h2>
        <p className="mb-8 mt-4 max-w-[560px] text-lg text-[color:var(--ink-soft)]">Nothing is typed twice. <Link href={`/how-it-connects?from=${s.slug}`} className="font-semibold underline underline-offset-4">See it on the map</Link>.</p>
        <Handover slug={s.slug} />
      </section>
      {used.length > 0 && (
        <section className="kh-wrap py-12" aria-labelledby="who">
          <h2 id="who" className="text-3xl font-semibold">Often used by</h2>
          <ul className="mt-6 flex flex-wrap gap-2">{used.map((i) => <li key={i.slug}><Link href={`/for/${i.slug}`} className="inline-flex min-h-11 items-center rounded-full border border-[color:var(--line)] px-4 text-base font-medium hover:bg-[color:var(--sheet)]">{i.name}</Link></li>)}</ul>
        </section>
      )}
      <FinalCall title={`Start with ${s.name.toLowerCase()}`} lead="Set it up in the trial and see a real customer go through it." />
    </>
  );
}
