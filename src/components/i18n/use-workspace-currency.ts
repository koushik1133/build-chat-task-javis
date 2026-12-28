"use client";

import { useFormat } from "./provider";

/**
 * The workspace's own currency (ISO code) for the initial value of a money
 * form. The app layout seeds it from the organisation settings, so forms never
 * hard-code "USD". The user can still pick another currency on the document.
 *
 *   const workspaceCurrency = useWorkspaceCurrency();
 *   const [currency, setCurrency] = useState(record?.currency ?? workspaceCurrency);
 */
export function useWorkspaceCurrency(): string {
  return useFormat().currency;
}
