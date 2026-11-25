import type { Metadata } from "next";
import Link from "next/link";
import { Manrope } from "next/font/google";
import { redirect } from "next/navigation";
import { FAQS, MOMENTS, SIGN_UP } from "@/components/landing/content";
import { HeroStage } from "@/components/landing/hero-stage";
import { Journey } from "@/components/landing/journey";
import { LiquidLogo } from "@/components/landing/liquid-logo";
import { LandingNav } from "@/components/landing/nav";
import { Reveal, WordReveal } from "@/components/landing/reveal";
import { Trades } from "@/components/landing/trades";
import { PLANS, TRIAL_DAYS } from "@/lib/plans/catalog";
import { createClient } from "@/lib/supabase/server";
import "@/components/landing/landing.css";

const manrope = Manrope({ subsets: ["latin"], variable: "--font-landing", display: "swap" });

const TITLE = "KernelHub | From first hello to paid, in one place";
const DESCRIPTION = "Answer enquiries, book visits, send quotes, finish the work and get paid. KernelHub keeps every customer's story in one place for small business teams.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, type: "website" },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
};

const faqJsonLd = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQS.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
}).replace(/</g, "\\u003c");

const fromPrice = PLANS.starter.price.month / 100;

function Trial({ className }: { className?: string }) {
  return <Link href={SIGN_UP} className={`kh-cta ${className ?? ""}`}>Start free trial</Link>;
}

export default async function Landing() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (user) redirect("/home");

  return (
    <div className={`kh-landing ${manrope.variable} min-h-screen`}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-[color:var(--sheet)] focus:px-4 focus:py-2">Skip to content</a>
      <LandingNav />

      <main id="main">
        <section className="kh-wrap pt-12 sm:pt-16">
          <div className="grid gap-8 md:grid-cols-[1.25fr_1fr] md:items-end">
            <h1 className="max-w-[680px] text-4xl font-semibold sm:text-6xl">From first hello<br className="hidden sm:block" /> to paid, without<br className="hidden sm:block" /> losing anyone</h1>
            <div>
              <p className="max-w-[520px] text-lg text-[color:var(--ink-soft)]">KernelHub answers your customers, books them in, gets the work done and collects the payment. Your whole team sees the same story.</p>
              <Trial className="mt-6 w-full sm:w-auto" />
              <p className="mt-3 text-sm text-[color:var(--ink-soft)]">{TRIAL_DAYS} days free. No card. Keep your data.</p>
            </div>
          </div>
          <div className="mt-10"><HeroStage /></div>
        </section>

        <section className="kh-wrap py-20 sm:py-24" aria-labelledby="week">
          <Reveal>
            <h2 id="week" className="max-w-[680px] text-3xl font-semibold sm:text-5xl">You know this week</h2>
            <p className="mt-4 max-w-[560px] text-lg text-[color:var(--ink-soft)]">Nothing went badly wrong. Things just fell into the gaps between your phone, your notebook and your inbox.</p>
          </Reveal>
          <div aria-hidden="true" className="mt-10 hidden pb-3 text-sm font-semibold md:grid md:grid-cols-[11rem_1fr_1fr] md:gap-8">
            <span />
            <span className="text-[color:var(--ink-soft)]">The week you know</span>
            <span>The same week with KernelHub</span>
          </div>
          <ol className="mt-10 divide-y md:mt-0 divide-[color:var(--line)] border-y border-[color:var(--line)]">
            {MOMENTS.map((m) => (
              <li key={m.time}>
                <Reveal className="grid gap-3 py-6 md:grid-cols-[11rem_1fr_1fr] md:gap-8">
                  <p className="text-sm font-semibold text-[color:var(--thread-ink)]">{m.time}</p>
                  <p className="text-base text-[color:var(--ink-soft)]"><span className="sr-only">Today: </span>{m.lost}</p>
                  <p className="text-base font-medium"><span className="sr-only">With KernelHub: </span>{m.kept}</p>
                </Reveal>
              </li>
            ))}
          </ol>
        </section>

        <section id="journey" className="scroll-mt-24 py-20 sm:py-24" aria-labelledby="journey-h">
          <div className="kh-wrap">
            <Reveal>
              <h2 id="journey-h" className="max-w-[680px] text-3xl font-semibold sm:text-5xl">One customer, followed all the way</h2>
              <p className="mt-4 max-w-[560px] text-lg text-[color:var(--ink-soft)]">Each page hands its work to the next. Step through an example visit and watch both sides.</p>
            </Reveal>
            <div className="mt-10"><Journey /></div>
          </div>
        </section>

        <section className="kh-wrap flex flex-col items-start gap-10 py-24 sm:py-32 md:flex-row md:items-center md:justify-between">
          <WordReveal lines={["Your customers remember", "how you made it easy.", "You should remember them."]} />
          <div className="hidden md:block"><LiquidLogo size={260} /></div>
        </section>

        <section id="for-you" className="kh-wrap scroll-mt-24 py-20 sm:py-24" aria-labelledby="for-you-h">
          <Reveal>
            <h2 id="for-you-h" className="max-w-[680px] text-3xl font-semibold sm:text-5xl">What a day looks like for you</h2>
            <p className="mt-4 max-w-[560px] text-lg text-[color:var(--ink-soft)]">Pick your kind of business. You only turn on the pages you need.</p>
          </Reveal>
          <div className="mt-10"><Trades /></div>
        </section>

        <section className="kh-wrap py-20 sm:py-24" aria-labelledby="say">
          <Reveal className="rounded-3xl bg-[color:var(--ink)] p-6 text-[color:var(--sheet)] sm:p-12">
            <h2 id="say" className="max-w-[680px] text-3xl font-semibold sm:text-5xl">You have the last word</h2>
            <p className="mt-4 max-w-[560px] text-lg opacity-80">The AI does the drafting. You decide how far it goes, and you can change your mind at any time.</p>
            <dl className="mt-10 grid gap-8 md:grid-cols-3">
              {[
                ["Draft only", "It prepares replies and paperwork. Nothing leaves until you press send."],
                ["Ask me first", "It lines up the action and waits. You approve, edit or turn it down."],
                ["Go ahead", "It handles the routine itself. Sensitive actions still stop for a person."],
              ].map(([t, d]) => (
                <div key={t}><dt className="text-xl font-semibold">{t}</dt><dd className="mt-2 text-base opacity-80">{d}</dd></div>
              ))}
            </dl>
          </Reveal>
        </section>

        <section id="questions" className="kh-wrap grid scroll-mt-24 gap-10 py-20 sm:py-24 md:grid-cols-[20rem_1fr]" aria-labelledby="q">
          <Reveal><h2 id="q" className="text-3xl font-semibold sm:text-5xl">Before you decide</h2></Reveal>
          <div className="kh-faq divide-y divide-[color:var(--line)] border-y border-[color:var(--line)]">
            {FAQS.map((f) => (
              <details key={f.q} className="py-2">
                <summary className="flex min-h-12 items-center justify-between gap-6 text-lg font-medium">
                  {f.q}
                  <span aria-hidden="true" className="kh-plus text-2xl leading-none text-[color:var(--thread-ink)]">+</span>
                </summary>
                <p className="max-w-[60ch] pb-4 text-base text-[color:var(--ink-soft)]">{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="kh-wrap pb-24">
          <Reveal className="rounded-3xl bg-[color:var(--lake-wash)] p-6 sm:p-12">
            <h2 className="max-w-[680px] text-3xl font-semibold sm:text-5xl">Start with the next customer who writes to you</h2>
            <p className="mt-4 max-w-[560px] text-lg text-[color:var(--ink-soft)]">Try every Growth feature for {TRIAL_DAYS} days. After that, stay on Free or choose a plan from ${fromPrice} a month.</p>
            <div className="mt-8 flex flex-col gap-4 sm:flex-row sm:items-center">
              <Trial />
              <Link href="/pricing" className="flex min-h-12 items-center justify-center text-base font-semibold underline underline-offset-4">Compare plans</Link>
            </div>
          </Reveal>
        </section>
      </main>

      <footer className="border-t border-[color:var(--line)]">
        <div className="kh-wrap flex flex-col gap-4 py-8 text-sm text-[color:var(--ink-soft)] sm:flex-row sm:items-center sm:justify-between">
          <p>&copy; {new Date().getFullYear()} KernelHub</p>
          <nav aria-label="Legal" className="flex flex-wrap gap-x-6 gap-y-2">
            <Link href="/pricing" className="underline-offset-4 hover:underline">Pricing</Link>
            <Link href="/privacy" className="underline-offset-4 hover:underline">Privacy policy</Link>
            <Link href="/terms" className="underline-offset-4 hover:underline">Terms of service</Link>
            <a href="mailto:koushik9924@gmail.com" className="underline-offset-4 hover:underline">Contact</a>
          </nav>
        </div>
      </footer>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: faqJsonLd }} />
    </div>
  );
}
