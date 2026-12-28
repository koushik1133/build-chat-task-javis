import { ServiceMap } from "@/components/site/map";
import { pageMeta } from "@/components/site/meta";
import { serviceBySlug } from "@/components/site/services";
import { FinalCall, PageHead } from "@/components/site/ui";

export const metadata = pageMeta("How it connects", "A map of every KernelHub service and the work each one hands to the next.", "/how-it-connects");

export default async function ConnectsPage({ searchParams }: { searchParams: Promise<{ from?: string }> }) {
  const { from } = await searchParams;
  const start = from && serviceBySlug(from) ? from : "jobs";
  return (
    <>
      <PageHead title="Pull one thread and see where it goes" lead="Left to right is your customer's path. Choose a service to see what reaches it and what it passes on." />
      <ServiceMap key={start} start={start} />
      <FinalCall title="One story, no retyping" lead="Follow a real customer through it in your trial." />
    </>
  );
}
