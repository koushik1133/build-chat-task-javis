import { ShieldCheck } from "lucide-react";
import { KERNELHUB_NAME } from "@/lib/brand";

export const metadata = { title: "Two step sign in", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default function TwoStepLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-background px-4 py-8">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-border bg-card">
            <ShieldCheck className="h-6 w-6" aria-hidden />
          </div>
          <p className="text-sm text-muted-foreground">{KERNELHUB_NAME}</p>
        </div>
        <div className="rounded-2xl border border-border bg-card p-5 shadow-sm sm:p-7">{children}</div>
      </div>
    </main>
  );
}
