import type { Metadata } from "next";
import Link from "next/link";
import { PlanGrid } from "@/components/plans/plan-grid";

export const metadata: Metadata = {
  title: "Pricing | KernelHub",
  description: "Simple plans for every team. Start with a 14-day Growth trial.",
};

/** Public pricing page (no auth). */
export default function PricingPage() {
  return (
    <div className="mx-auto w-full max-w-7xl px-4 py-12 sm:px-6 sm:py-16">
      <header className="mb-8 max-w-2xl">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">KernelHub</p>
        <h1 className="mt-1 max-w-[680px] text-4xl font-semibold sm:text-6xl">Plans that grow with your team</h1>
        <p className="mt-2 text-muted-foreground">Every new workspace starts with a 14-day Growth trial. No card needed. After the trial you keep your data and move to Free unless you pick a plan.</p>
      </header>
      <PlanGrid currency="USD" publicMode />
      <p className="mt-6 text-sm text-muted-foreground">
        Already have an account? <Link className="underline underline-offset-2" href="/login">Sign in</Link> to manage your plan.
      </p>
    </div>
  );
}
