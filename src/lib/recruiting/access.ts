import { RecruitingError } from "./errors";
import { requireApplication } from "./applications";
import { isOnPanel } from "./scorecards";
import type { ApplicationDTO } from "./types";

/**
 * Per-application access. Team viewers (managers and up) see every
 * application; anyone else only the ones whose interview panel they sit on.
 * Only team editors may change the pipeline, and only they bypass scorecard
 * blindness.
 */

export interface ScopeLike {
  dataId: string;
  userId: string;
  role: string;
  can(area: "team", edit?: boolean): boolean;
}

export interface AppAccess {
  app: ApplicationDTO;
  canManage: boolean;
  onPanel: boolean;
  /** Bypass scorecard blindness (team editors only). */
  seeAllScorecards: boolean;
}

export async function applicationAccess(scope: ScopeLike, applicationId: string): Promise<AppAccess> {
  const app = await requireApplication(scope.dataId, applicationId);
  const canManage = scope.can("team", true);
  const onPanel = await isOnPanel(scope.dataId, app.id, app.posting_id, scope.userId);
  // Non-team members who are not on the panel get a 404: they should not learn the application exists.
  if (!scope.can("team", false) && !onPanel) throw new RecruitingError(404, "Application not found");
  return { app, canManage, onPanel, seeAllScorecards: canManage };
}

export function requireManage(access: AppAccess): void {
  if (!access.canManage) throw new RecruitingError(403, "Your role cannot change the hiring pipeline");
}
