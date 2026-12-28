/** A place reviews come from. Providers never touch the database: they get credentials and return plain data. */

export interface ReviewAuth { access_token?: string; refresh_token?: string; expires_at?: number }

export interface ReviewLocation { account_ref: string; location_ref: string; name: string; public_url: string | null }

export interface RemoteReview {
  external_id: string;
  author: string;
  rating: number;
  body: string | null;
  reviewed_at: string;
  reply: string | null;
}

export interface ListReviewsResult { reviews: RemoteReview[]; next_cursor: string | null; auth?: ReviewAuth }

export interface ReviewProvider {
  id: "google" | "simulated";
  label: string;
  configured(): boolean;
  unavailableReason(): string | null;
  authorizeUrl(state: string, redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<ReviewAuth>;
  listLocations(auth: ReviewAuth): Promise<{ locations: ReviewLocation[]; auth?: ReviewAuth }>;
  /** Newest first; `cursor` pages backwards. A refreshed token comes back in `auth`. */
  listReviews(auth: ReviewAuth, source: { account_ref: string; location_ref: string }, cursor: string | null): Promise<ListReviewsResult>;
  /** Post (or replace) the owner's public reply. */
  postReply(auth: ReviewAuth, source: { account_ref: string; location_ref: string }, externalId: string, text: string): Promise<{ auth?: ReviewAuth }>;
}
