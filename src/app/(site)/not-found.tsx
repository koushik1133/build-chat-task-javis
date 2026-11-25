import Link from "next/link";

export default function NotFound() {
  return (
    <div className="kh-wrap py-24">
      <h1 className="text-4xl font-semibold sm:text-6xl">We lost the thread</h1>
      <p className="mt-6 text-lg text-[color:var(--ink-soft)]">That page is not here. It may have moved.</p>
      <div className="mt-8 flex flex-wrap gap-6 text-base font-semibold"><Link href="/services" className="inline-flex min-h-11 items-center underline underline-offset-4">All services</Link><Link href="/" className="inline-flex min-h-11 items-center underline underline-offset-4">Home</Link></div>
    </div>
  );
}
