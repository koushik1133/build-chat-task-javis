import Link from "next/link";

export default function LearnNotFound() {
  return (
    <div className="mx-auto max-w-lg px-4 py-20 text-center">
      <h1 className="text-xl font-semibold">Course not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">This course is not available. It may have been unpublished or the link is wrong.</p>
      <Link href="/" className="mt-4 inline-flex min-h-11 items-center text-sm text-primary underline-offset-4 hover:underline">Go home</Link>
    </div>
  );
}
