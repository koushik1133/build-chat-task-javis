/** Domain error for spend: carries the HTTP status the routes return. */
export class SpendError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "SpendError";
  }
}
