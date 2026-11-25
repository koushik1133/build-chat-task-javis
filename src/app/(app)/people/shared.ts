import type { ChecklistTaskDTO } from "@/lib/people/types";
import type { InterviewDTO } from "@/lib/recruiting/types";

/** Shape of GET /api/people/me (client-safe). */
export interface Me {
  user_id: string;
  staff_id: string | null;
  role: string;
  is_admin: boolean;
  can_view_team: boolean;
  can_manage_team: boolean;
  tasks: Array<ChecklistTaskDTO & { checklist_title: string }>;
  interviews: InterviewDTO[];
  members: Array<{ user_id: string; name: string; staff_id: string | null }>;
}

export type Notice = { tone: "success" | "error"; text: string };

export const errText = (e: unknown, fallback: string) => (e instanceof Error ? e.message : fallback);
