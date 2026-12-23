"use client";

import { Lock } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Empty } from "@/components/ui/feedback";
import { NavLink } from "@/components/nav-link";

/** A whole page the signed-in role may not open: named, so it is clear which page was refused, and why. */
export function NoAccess({ title }: { title: string }) {
  return (
    <PageContainer title={title}>
      <Empty
        className="mx-auto max-w-lg"
        icon={<Lock className="h-5 w-5" aria-hidden />}
        title="Your role cannot open this page"
        text="Ask the workspace owner or an admin if you need it. They can change what each role sees under Settings, then Team."
        action={
          <Button asChild variant="outline" touch>
            <NavLink href="/home">Back to Home</NavLink>
          </Button>
        }
      />
    </PageContainer>
  );
}
