/** Domain error for the learning module: carries an HTTP status and a stable machine code. */
export class LearningError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly extra?: Record<string, unknown>
  ) {
    super(message ?? code);
    this.name = "LearningError";
  }
}

export const notFound = (what = "Course") => new LearningError(404, "not_found", `${what} not found`);
