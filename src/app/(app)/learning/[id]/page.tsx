"use client";

import { useParams } from "next/navigation";
import { CourseBuilder } from "@/components/learning/course-builder";

/** Course builder: curriculum (sections, lessons, quizzes), settings, price, cohorts and publishing. */
export default function CourseBuilderPage() {
  const { id } = useParams<{ id: string }>();
  return <CourseBuilder courseId={id} />;
}
