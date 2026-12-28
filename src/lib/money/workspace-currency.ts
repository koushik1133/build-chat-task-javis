import { getOrgSettings } from "@/lib/org-settings";
import { DEFAULT_CURRENCY, isCurrencyCode } from "@/lib/i18n/format";

/**
 * The workspace's own currency: the single source for "which currency does a
 * new quote, invoice, product, service, register or import start in".
 *
 * It is the organisation currency the owner picks in onboarding and can change
 * in Settings (`organizations.settings.currency`, keyed by the data id). The
 * ledger's base currency is a separate, fixed-once-posted choice that only
 * *defaults* to this value (see `getLedgerSettings`), so multi-currency
 * documents still convert to base in the books.
 *
 * Server only. Client forms read the same value through
 * `useWorkspaceCurrency()` in `@/components/i18n/use-workspace-currency`.
 */
export async function getWorkspaceCurrency(dataId: string): Promise<string> {
  const settings = await getOrgSettings(dataId).catch(() => null);
  const code = settings?.currency;
  return code && isCurrencyCode(code) ? code.toUpperCase() : DEFAULT_CURRENCY;
}

/**
 * Currency to store on a new record: the caller's explicit choice (upper-cased,
 * any 3-letter code, so multi-currency documents keep working) or else the
 * workspace currency. Existing records are never re-resolved.
 */
export async function resolveCurrency(dataId: string, explicit?: string | null): Promise<string> {
  const given = typeof explicit === "string" ? explicit.trim().toUpperCase() : "";
  if (/^[A-Z]{3}$/.test(given)) return given;
  return getWorkspaceCurrency(dataId);
}
