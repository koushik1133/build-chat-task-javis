import { z } from "zod";

/** The one-time key a refund dialog sends. Kept apart so browser code can import schemas that use it. */
export const RefundRequestKey = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/);
