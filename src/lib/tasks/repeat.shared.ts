/** The part of repeating tasks that screens import: no database, no zod. */

export const TASK_REPEATS = ["daily", "weekly", "monthly"] as const;
export type TaskRepeat = (typeof TASK_REPEATS)[number];

export function isTaskRepeat(v: unknown): v is TaskRepeat {
  return typeof v === "string" && (TASK_REPEATS as readonly string[]).includes(v);
}

export const REPEAT_LABEL: Record<TaskRepeat, string> = { daily: "Repeats daily", weekly: "Repeats weekly", monthly: "Repeats monthly" };
export const REPEAT_OPTION: Record<TaskRepeat, string> = { daily: "Every day", weekly: "Every week", monthly: "Every month" };

export const MAX_TASK_NOTES = 5_000;
export const MAX_TASK_COMMENT = 4_000;
