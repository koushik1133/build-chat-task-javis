import { pageMeta } from "@/components/site/meta";
import { FinalCall, PageHead } from "@/components/site/ui";

export const metadata = pageMeta("Security and privacy", "How KernelHub protects your business and your customers, and what it does not claim.", "/security");

const FACTS: [string, string][] = [
  ["Your data stays yours", "Every record belongs to one workspace and every request is checked against it. Export everything whenever you want."],
  ["People see what they need", "Roles set what each person can view and change. Sensitive changes are written to an audit log."],
  ["AI asks first", "You set how far each agent may go. Risky actions wait for a person, and text from outside is treated as untrusted."],
  ["Card details never touch us", "Customers enter their card on the payment provider's page. Amounts are always calculated on the server."],
  ["Links that expire", "Private customer links are hard to guess, stored only as a fingerprint, and can be switched off."],
  ["Keys kept locked", "Connection keys are encrypted. In production the app refuses to store them without an encryption key."],
  ["Your customers' rights", "Consent records, access and deletion requests, retention rules and an incident log are built in."],
  ["Everything can be signed", "Outgoing webhooks are signed, and signed documents carry a fingerprint that shows if they change."],
];

export default function SecurityPage() {
  return (
    <>
      <PageHead title="Careful with what you trust us with" lead="Plain facts about how it works, and an honest note about what we do not claim." />
      <dl className="kh-wrap grid gap-x-8 gap-y-10 sm:grid-cols-2">{FACTS.map(([t, d]) => <div key={t}><dt className="text-xl font-semibold">{t}</dt><dd className="mt-2 text-lg text-[color:var(--ink-soft)]">{d}</dd></div>)}</dl>
      <section className="kh-wrap py-16" aria-labelledby="not"><div className="rounded-3xl border border-[color:var(--line)] p-6 sm:p-8"><h2 id="not" className="text-2xl font-semibold">What we do not claim</h2><p className="mt-4 max-w-[65ch] text-lg text-[color:var(--ink-soft)]">KernelHub does not hold a security certification such as SOC 2 or ISO 27001 today. The tools here help you meet privacy rules, but they do not replace advice about the law where you work.</p></div></section>
      <FinalCall title="Found a problem?" lead="Tell us through the contact page and describe what you saw. We read every report." />
    </>
  );
}
