/** Domain error for recruiting + people ops; `status` maps straight to the HTTP response. */
export class RecruitingError extends Error {
  constructor(public readonly status: number, message: string, public readonly details?: Record<string, unknown>) {
    super(message);
    this.name = "RecruitingError";
  }
}

export function errorCode(status: number): string {
  if (status === 404) return "not_found";
  if (status === 409) return "conflict";
  if (status === 403) return "forbidden";
  if (status === 413) return "payload_too_large";
  if (status === 415) return "unsupported_media_type";
  if (status === 429) return "rate_limited";
  if (status === 400) return "bad_request";
  return "error";
}
