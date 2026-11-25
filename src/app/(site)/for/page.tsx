import Link from "next/link";
import { pageMeta } from "@/components/site/meta";
import { INDUSTRIES } from "@/components/site/services";
import { FinalCall, PageHead } from "@/components/site/ui";

export const metadata = pageMeta("By business", "See how KernelHub fits your kind of business.", "/for");

export default function ForPage() {
  return (
    <>
      <PageHead title="Built around how you work" lead="Choose the business closest to yours. You can mix and match later." />
      <ul className="kh-wrap grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {INDUSTRIES.map((i) => (
          <li key={i.slug}><Link href={`/for/${i.slug}`} className="block h-full rounded-2xl bg-[color:var(--sheet)] p-6 transition-transform duration-300 hover:-translate-y-1 motion-reduce:transform-none"><span className="block text-xl font-semibold">{i.name}</span><span className="mt-2 block text-base">{i.headline}</span><span className="mt-3 block text-sm text-[color:var(--ink-soft)]">{i.who}</span></Link></li>
        ))}
      </ul>
      <FinalCall title="Do not see yours?" lead="Custom records let you shape KernelHub to almost any work. Ask us and we will tell you honestly if it fits." />
    </>
  );
}
