"use client";

import { useParams } from "next/navigation";
import { LearnerPlayer } from "@/components/learning/learner-player";

/** Internal training player: the signed-in member learns as their workforce staff profile. */
export default function TrainingCoursePage() {
  const { enrollment } = useParams<{ enrollment: string }>();
  return (
    <div className="h-full overflow-y-auto">
      <LearnerPlayer apiBase={`/api/learning/me/${encodeURIComponent(enrollment)}`} backHref="/learning?tab=training" backLabel="Back to my training" />
    </div>
  );
}
