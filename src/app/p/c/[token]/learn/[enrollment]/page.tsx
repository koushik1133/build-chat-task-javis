"use client";

import { useParams } from "next/navigation";
import { LearnerPlayer } from "@/components/learning/learner-player";

/** Portal lesson player: the portal token proves the contact; the enrolment must belong to them. */
export default function PortalCoursePage() {
  const { token, enrollment } = useParams<{ token: string; enrollment: string }>();
  return <LearnerPlayer apiBase={`/api/p/portal/${encodeURIComponent(token)}/learning/${encodeURIComponent(enrollment)}`} backHref={`/p/c/${encodeURIComponent(token)}`} backLabel="Back to your portal" />;
}
