import { pageMeta } from "@/components/site/meta";
import { CONNECTIONS } from "@/components/site/services";
import { FinalCall, PageHead } from "@/components/site/ui";

export const metadata = pageMeta("Connections", "Email, calendars, phones, payments, accounting and more that work with KernelHub.", "/integrations");

export default function ConnectionsPage() {
  return (
    <>
      <PageHead title="Keep the tools you like" lead="Connect your own accounts. Where one is not connected yet, most features run in a safe practice mode so you can try them." />
      <ul className="kh-wrap divide-y divide-[color:var(--line)] border-y border-[color:var(--line)]">
        {CONNECTIONS.map((c) => <li key={c.name} className="grid gap-1 py-6 md:grid-cols-[14rem_16rem_1fr] md:gap-8"><span className="text-sm font-semibold text-[color:var(--thread-ink)]">{c.kind}</span><span className="text-lg font-semibold">{c.name}</span><span className="text-lg text-[color:var(--ink-soft)]">{c.does}</span></li>)}
      </ul>
      <FinalCall title="Need another one?" lead="Use the public API or signed webhooks, or tell us what you rely on." />
    </>
  );
}
