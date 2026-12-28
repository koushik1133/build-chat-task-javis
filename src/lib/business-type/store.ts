import { mergeOrgSettings, readOrgSettingsRaw } from "@/lib/onboarding/status";
import { getBusinessType, isBusinessTypeId, type BusinessDefaults, type BusinessTypeId } from "./index";

/** Where the workspace's business type lives: `organizations.settings.business_type` (other settings untouched). */

export interface WorkspaceBusinessType {
  type: BusinessTypeId;
  defaults: BusinessDefaults;
}

export async function getWorkspaceBusinessType(dataId: string): Promise<BusinessTypeId | null> {
  const raw = await readOrgSettingsRaw(dataId);
  return isBusinessTypeId(raw.business_type) ? raw.business_type : null;
}

/** Remember the type and the defaults it starts with. Returns what was stored, or null for an unknown id. */
export async function setWorkspaceBusinessType(dataId: string, id: string): Promise<WorkspaceBusinessType | null> {
  const t = getBusinessType(id);
  if (!t) return null;
  await mergeOrgSettings(dataId, { business_type: t.id, business_defaults: t.defaults });
  return { type: t.id, defaults: t.defaults };
}
