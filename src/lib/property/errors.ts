/** Property module domain error. */
export class PropertyError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
    public readonly detail: Record<string, unknown> = {}
  ) {
    super(message);
    this.name = "PropertyError";
  }
}

export const notFound = (what: string): PropertyError => new PropertyError("not_found", `${what} not found`, 404);

export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  const cause = "cause" in err ? (err as { cause?: { code?: unknown } | null }).cause : null;
  return code === "23505" || String(cause?.code ?? "") === "23505";
}
