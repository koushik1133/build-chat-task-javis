"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { GraduationCap } from "lucide-react";
import { PageContainer } from "@/components/page-container";
import { Banner, Loading } from "@/components/ui/feedback";
import { TabPanel, Tabs } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { CoursesTab } from "@/components/learning/courses-tab";
import { EnrollmentsTab } from "@/components/learning/enrollments-tab";
import { GradingTab } from "@/components/learning/grading-tab";
import { AnalyticsTab } from "@/components/learning/analytics-tab";
import { TrainingTab } from "@/components/learning/training-tab";
import type { Notice } from "@/components/learning/shared";

type Tab = "courses" | "enrollments" | "grading" | "analytics" | "training";
const TABS: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: "courses", label: "Courses" },
  { id: "enrollments", label: "Learners" },
  { id: "grading", label: "Grading" },
  { id: "analytics", label: "Analytics" },
  { id: "training", label: "My training" },
];

export default function LearningPage() {
  return (
    <Suspense fallback={<PageContainer wide title="Learning"><Loading label="Loading learning…" /></PageContainer>}>
      <Inner />
    </Suspense>
  );
}

function Inner() {
  const router = useRouter();
  const search = useSearchParams();
  const raw = search.get("tab");
  const tab: Tab = TABS.some((t) => t.id === raw) ? (raw as Tab) : "courses";
  const [notice, setNotice] = useState<Notice | null>(null);
  const setTab = (t: Tab) => router.replace(t === "courses" ? "/learning" : `/learning?tab=${t}`);
  return (
    <PageContainer
      wide
      title="Learning"
      description="Sell or run courses: lessons, drip schedules, quizzes, assignments and certificates — for customers and for your own team."
      icon={<GraduationCap className="h-5 w-5" aria-hidden />}
    >
      {notice && <Banner tone={notice.tone} onDismiss={() => setNotice(null)} className="mb-4">{notice.text}</Banner>}
      <div className="mb-4 max-w-full overflow-x-auto">
        <Tabs id="learn-tabs" label="Learning" value={tab} onChange={setTab} className="w-fit" tabs={TABS} />
      </div>
      {TABS.map((t) => (
        <TabPanel key={t.id} id="learn-tabs" value={t.id} className={cn(tab !== t.id && "hidden")}>
          {tab === t.id && t.id === "courses" && <CoursesTab notify={setNotice} />}
          {tab === t.id && t.id === "enrollments" && <EnrollmentsTab notify={setNotice} />}
          {tab === t.id && t.id === "grading" && <GradingTab notify={setNotice} />}
          {tab === t.id && t.id === "analytics" && <AnalyticsTab />}
          {tab === t.id && t.id === "training" && <TrainingTab notify={setNotice} />}
        </TabPanel>
      ))}
    </PageContainer>
  );
}
