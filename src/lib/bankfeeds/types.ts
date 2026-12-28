/** Bank feed provider contract. Amounts are minor units of the account currency: positive = money in, negative = money out. */

export interface FeedInstitution {
  id: string;
  name: string;
  country: string;
}

export interface FeedAccount {
  external_id: string;
  name: string;
  /** Last digits only. A full account number never leaves the provider. */
  mask: string | null;
  currency: string;
}

export interface FeedTransaction {
  external_id: string;
  posted_at: string; // YYYY-MM-DD
  description: string;
  amount_minor: number;
  reference: string | null;
  /** Not settled yet: skipped until the bank posts it. */
  pending?: boolean;
}

export interface FeedPage {
  transactions: FeedTransaction[];
  /** Transactions the bank withdrew since the last page. */
  removed?: string[];
  /** Closing balance after the newest transaction, when known. */
  balance_minor?: number | null;
  cursor: string;
  has_more: boolean;
}

export interface ConnectInput {
  institution_id: string;
  /** One-time code from the provider's own consent screen. */
  public_token?: string | null;
  /** Per-connection seed. */
  org_ref: string;
  /** Base currency of the books (the simulated bank uses it). */
  currency: string;
}

export interface BankFeedProvider {
  id: string;
  label: string;
  /** True when no money or real account is involved. */
  simulated: boolean;
  configured(): boolean;
  institutions(): Promise<FeedInstitution[]>;
  connect(input: ConnectInput): Promise<{ access_token: string; institution_name: string; accounts: FeedAccount[] }>;
  transactions(accessToken: string, args: { external_id: string; currency: string; cursor: string | null; start_date: string; today: string }): Promise<FeedPage>;
  revoke(accessToken: string): Promise<void>;
}

export class FeedError extends Error {
  constructor(
    public readonly code: "reauth" | "unavailable" | "not_configured" | "invalid",
    message: string
  ) {
    super(message);
    this.name = "FeedError";
  }
}
