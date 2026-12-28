"use client";

import { useState } from "react";
import { Banner } from "@/components/ui/feedback";
import { PageContainer } from "@/components/page-container";
import { MembersCard } from "@/components/security/members-card";
import { PolicyCard } from "@/components/security/policy-card";
import { SessionsCard } from "@/components/security/sessions-card";
import { TwoStepCard } from "@/components/security/two-step-card";

export type Notice = { tone: "success" | "error" | "info"; text: string };

export default function SecuritySettingsPage() {
  const [notice, setNotice] = useState<Notice | null>(null);
  return (
    <PageContainer title="Security" description="Two step sign in, the devices you are signed in on, and the rules of this workspace.">
      {notice && (
        <Banner tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Banner>
      )}
      <div className="space-y-6">
        <TwoStepCard notify={setNotice} />
        <SessionsCard notify={setNotice} />
        <PolicyCard notify={setNotice} />
        <MembersCard notify={setNotice} />
      </div>
    </PageContainer>
  );
}
