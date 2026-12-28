import { ContactForm } from "@/components/site/contact-form";
import { pageMeta } from "@/components/site/meta";
import { PageHead } from "@/components/site/ui";

export const metadata = pageMeta("Contact", "Ask a question about KernelHub.", "/contact");
const EMAIL = "koushik9924@gmail.com";

export default function ContactPage() {
  return (
    <>
      <PageHead title="Tell us what is getting in the way" lead="A person reads every message. If KernelHub is not right for you, we will say so." />
      <div className="kh-wrap grid gap-12 pb-24 md:grid-cols-[1fr_18rem]">
        <ContactForm email={EMAIL} />
        <aside><h2 className="text-xl font-semibold">Prefer email?</h2><p className="mt-2 text-base text-[color:var(--ink-soft)]">Write to <a className="font-semibold underline underline-offset-4" href={`mailto:${EMAIL}`}>{EMAIL}</a></p></aside>
      </div>
    </>
  );
}
