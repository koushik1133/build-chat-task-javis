import { PageContainer } from "@/components/page-container";

/** Shown when the signed-in person cannot open AI Studio. */
export function StudioDenied({ code }: { code: string }) {
  const message =
    code === "FORBIDDEN"
      ? "You do not have access to sites in this workspace. Ask an owner to give you access."
      : code === "UNAVAILABLE"
        ? "The database could not be reached. Try again in a moment."
        : "Sign in again to open AI Studio.";
  return (
    <PageContainer title="AI Studio">
      <p role="alert" className="rounded-xl border border-border bg-card p-6 text-sm">
        {message}
      </p>
    </PageContainer>
  );
}
