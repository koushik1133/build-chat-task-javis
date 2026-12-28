export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-xl space-y-3 px-4 py-6" role="status" aria-busy="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-16 animate-pulse rounded-xl bg-secondary motion-reduce:animate-none" />
      ))}
    </div>
  );
}
