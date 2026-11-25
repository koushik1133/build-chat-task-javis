import Link from "next/link";

export default function GiveNotFound() {
  return (
    <div className="mx-auto w-full max-w-xl px-4 py-16 text-center sm:px-6">
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">This campaign or page is not available. It may have ended or the link may be wrong.</p>
      <Link href="/" className="mt-6 inline-block text-sm underline underline-offset-4">Go to the home page</Link>
    </div>
  );
}
