import { ServiceFinder } from "@/components/site/finder";
import { pageMeta } from "@/components/site/meta";
import { FinalCall, PageHead } from "@/components/site/ui";

export const metadata = pageMeta("All services", "Everything KernelHub does for a small business, in the order your customer meets it.", "/services");

export default function ServicesPage() {
  return (
    <>
      <PageHead title="Everything you need, when you need it" lead="Start with the part that hurts. Each service works alone and gets better next to the others." />
      <ServiceFinder />
      <FinalCall title="Try the first one today" lead="Turn on one service, or all of them. You can change your mind whenever you like." />
    </>
  );
}
