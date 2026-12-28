import type { RemoteReview, ReviewProvider } from "./types";

/** Built-in source for trying the feature without an account: a fixed set of reviews, replies go nowhere. */

const SAMPLE: Array<Omit<RemoteReview, "external_id" | "reviewed_at"> & { days: number }> = [
  { author: "Dana Whitfield", rating: 5, body: "Quick, friendly and tidy. Would book again.", reply: null, days: 3 },
  { author: "Marcus Oyelaran", rating: 4, body: "Good work, arrived a little late but kept me posted.", reply: null, days: 12 },
  { author: "Priya Nair", rating: 2, body: "The result was not what we agreed and nobody called me back.", reply: null, days: 20 },
  { author: "Tomás Rivera", rating: 5, body: null, reply: "Thank you, Tomás.", days: 41 },
];

export const simulatedProvider: ReviewProvider = {
  id: "simulated",
  label: "Simulated source",
  configured: () => true,
  unavailableReason: () => null,
  authorizeUrl: () => "",
  async exchangeCode() {
    return {};
  },
  async listLocations() {
    return { locations: [{ account_ref: "sim", location_ref: "sim-1", name: "Sample location", public_url: null }] };
  },
  async listReviews(_auth, source) {
    return {
      reviews: SAMPLE.map((s, i) => ({ external_id: `${source.location_ref}-${i + 1}`, author: s.author, rating: s.rating, body: s.body, reply: s.reply, reviewed_at: new Date(Date.now() - s.days * 86_400_000).toISOString() })),
      next_cursor: null,
    };
  },
  async postReply() {
    return {};
  },
};
