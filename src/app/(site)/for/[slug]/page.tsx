import { notFound } from "next/navigation";
import { pageMeta } from "@/components/site/meta";
import { INDUSTRIES, industryBySlug, serviceBySlug } from "@/components/site/services";
import { FinalCall, PageHead, ServiceLink, Trial } from "@/components/site/ui";

export const dynamicParams = false;
export const generateStaticParams = () => INDUSTRIES.map((x) => ({ slug: x.slug }));

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }) {
  const i = industryBySlug((await params).slug);
  return i ? pageMeta(`For ${i.name.toLowerCase()}`, `${i.headline}. ${i.who}.`, `/for/${i.slug}`) : {};
}

export default async function IndustryPage({ params }: { params: Promise<{ slug: string }> }) {
  const i = industryBySlug((await params).slug);
  if (!i) notFound();
  return (
    <>
      <PageHead back={{ href: "/for", label: i.name }} title={i.headline} lead={i.who} />
      <div className="kh-wrap -mt-4 pb-12"><Trial /></div>
      <section className="kh-wrap" aria-labelledby="change">
        <h2 id="change" className="text-3xl font-semibold">What changes</h2>
        <dl className="mt-6 divide-y divide-[color:var(--line)] border-y border-[color:var(--line)]">
          {i.problems.map(([a, b]) => <div key={a} className="grid gap-2 py-6 md:grid-cols-2 md:gap-8"><dt className="text-lg text-[color:var(--ink-soft)]">{a}</dt><dd className="text-lg font-medium">{b}</dd></div>)}
        </dl>
      </section>
      <section className="kh-wrap py-16" aria-labelledby="uses">
        <h2 id="uses" className="text-3xl font-semibold">The services you would use</h2>
        <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{i.services.map((x) => { const s = serviceBySlug(x); return s ? <li key={x}><ServiceLink service={s} /></li> : null; })}</ul>
      </section>
      <section className="kh-wrap py-12" aria-labelledby="first">
        <h2 id="first" className="text-3xl font-semibold">Your first hour</h2>
        <ol className="mt-6 grid gap-4 md:grid-cols-3">{i.first.map((x, n) => <li key={x} className="rounded-2xl border border-[color:var(--line)] p-6"><span className="text-sm font-semibold text-[color:var(--thread-ink)]">Step {n + 1}</span><span className="mt-2 block text-xl font-semibold">{x}</span></li>)}</ol>
      </section>
      <FinalCall title="See it with your own work" lead="Load sample data to look around, then clear it and add your own." />
    </>
  );
}
