/** Domain error for manufacturing/asset routes: `code` maps to an HTTP status in ./http.ts. */
export type MfgErrorCode = "not_found" | "bad_state" | "invalid" | "shortage" | "bom_cycle" | "no_bom" | "conflict";

export class MfgError extends Error {
  constructor(
    public readonly code: MfgErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "MfgError";
  }
}

export function isMfgError(e: unknown): e is MfgError {
  return e instanceof MfgError || (e instanceof Error && e.name === "MfgError");
}
