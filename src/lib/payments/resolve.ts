import { queryOne } from "@/lib/dsql";
import { accountRow, activeAccount, providerOfAccount } from "./accounts";
import { PaymentProviderError, PaymentsNotSetUpError } from "./errors";
import { getProvider, isProviderId, simulatedPaymentsAllowed } from "./index";
import { simulatedProvider } from "./simulated";
import type { FeatureSupport, PaymentProvider, PaymentProviderId, ProviderFeature } from "./types";

/**
 * Which payment account a workspace's customers pay into. Nothing here reads the platform's keys for new
 * payments: `dataId` always comes from a server side record (session scope, share token, stored row).
 */

export interface BoundProvider {
  provider: PaymentProvider;
  /** Null for the simulated provider and for payments taken before workspaces had their own accounts. */
  accountId: string | null;
  mode: "test" | "live" | "simulated" | "legacy";
}

/** The provider for NEW payments of a workspace. Throws `PaymentsNotSetUpError` when it has none. */
export async function providerFor(dataId: string): Promise<BoundProvider> {
  const row = await activeAccount(dataId);
  if (row) return { provider: providerOfAccount(row), accountId: row.id, mode: row.mode };
  if (simulatedPaymentsAllowed()) return { provider: simulatedProvider, accountId: null, mode: "simulated" };
  throw new PaymentsNotSetUpError();
}

/** The provider an EXISTING payment or saved method belongs to: refunds and later charges always go back there. */
export async function providerForAccount(dataId: string, accountId: string | null | undefined, providerId: string | null | undefined): Promise<BoundProvider> {
  if (accountId) {
    const row = await accountRow(dataId, accountId);
    if (!row) throw new PaymentProviderError("not_sent", "account_missing", "The payment account this was taken with is not in this workspace");
    if (row.provider !== providerId && providerId) throw new PaymentProviderError("not_sent", "account_mismatch", "This payment belongs to another provider");
    if (row.status === "disconnected" || !row.credentials) throw new PaymentProviderError("not_sent", "account_disconnected", `${row.display_name} is disconnected. Connect it again in Settings, Payments.`);
    return { provider: providerOfAccount(row), accountId: row.id, mode: row.mode };
  }
  if (providerId === "stripe" || providerId === "razorpay") {
    // Taken before workspaces had their own accounts: that money is in the platform's account.
    return { provider: getProvider(providerId), accountId: null, mode: "legacy" };
  }
  // Giving back a simulated payment moves nothing; charging one is refused where it matters (`chargeSavedOnce`).
  return { provider: simulatedProvider, accountId: null, mode: "simulated" };
}

/** Is this provider id one that moves money online (as opposed to cash, a gift card or a deposit)? */
export const isOnlineProvider = (id: string | null | undefined): id is PaymentProviderId => isProviderId(id);

/* ── capabilities ────────────────────────────────────────────────────── */

export interface PaymentCapabilities {
  provider: PaymentProviderId | null;
  mode: "test" | "live" | "simulated" | null;
  simulated: boolean;
  /** An account is chosen (or simulated payments are allowed). */
  ready: boolean;
  checkout: FeatureSupport;
  refund: FeatureSupport;
  savedMethods: FeatureSupport;
  /** Saving a card needs the customer's phone number first. */
  needsPhone: boolean;
}

const no = (reason: string): FeatureSupport => ({ supported: false, reason });

/** What this workspace can do right now. Screens hide what cannot work and say why. Never calls a provider. */
export async function capabilities(dataId: string, currency?: string | null): Promise<PaymentCapabilities> {
  let bound: BoundProvider;
  try {
    bound = await providerFor(dataId);
  } catch (err) {
    if (!(err instanceof PaymentsNotSetUpError)) throw err;
    return { provider: null, mode: null, simulated: false, ready: false, checkout: no("not_set_up"), refund: no("not_set_up"), savedMethods: no("not_set_up"), needsPhone: false };
  }
  const p = bound.provider;
  const f = (x: ProviderFeature): FeatureSupport => p.supports(x, currency);
  return {
    provider: p.id,
    mode: bound.mode === "legacy" ? null : bound.mode,
    simulated: p.id === "simulated",
    ready: true,
    checkout: f("checkout"),
    refund: f("refund"),
    savedMethods: f("savedMethods"),
    needsPhone: p.id === "razorpay",
  };
}

/** For public pages: which button to show. */
export interface PublicPayState {
  provider: PaymentProviderId | null;
  simulated: boolean;
  checkout: boolean;
  savedMethods: boolean;
}
export async function publicPayState(dataId: string, currency?: string | null): Promise<PublicPayState> {
  const c = await capabilities(dataId, currency);
  return { provider: c.provider, simulated: c.simulated, checkout: c.checkout.supported, savedMethods: c.savedMethods.supported };
}

/** Guard for a public checkout, before anything is reserved. */
export async function canTakePayments(dataId: string, currency?: string | null): Promise<boolean> {
  return (await capabilities(dataId, currency)).checkout.supported;
}

/** Can the customer keep a card: the workspace's provider allows it and has what it needs about them. */
export async function canSaveFor(dataId: string, currency: string, contactId: string): Promise<FeatureSupport> {
  const c = await capabilities(dataId, currency);
  if (!c.savedMethods.supported || !c.needsPhone) return c.savedMethods;
  const contact = await queryOne<{ phone: string | null }>(`SELECT phone FROM crm_contacts WHERE id = $1 AND user_id = $2`, [contactId, dataId]);
  return contact?.phone ? c.savedMethods : no("phone_required");
}
