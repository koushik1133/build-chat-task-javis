import { rateLimitAsync } from "@/lib/request-limits";

const HOUR = 3_600_000;

/**
 * Every public booking emails the address typed in, and so does cancelling it. Without a limit per address anyone
 * could flood a stranger's inbox in the business's name; the limit per business keeps its daily email allowance.
 */
export async function bookingEmailAllowed(dataId: string, email: string): Promise<boolean> {
  if (!(await rateLimitAsync(`book-email:${dataId}:${email.trim().toLowerCase()}`, 6, HOUR)).allowed) return false;
  return (await rateLimitAsync(`book-business:${dataId}`, 200, HOUR)).allowed;
}
