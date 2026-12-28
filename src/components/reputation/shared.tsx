"use client";

import { Star } from "lucide-react";

export type Notice = { tone: "success" | "error"; text: string };

export function RatingStars({ rating }: { rating: number }) {
  return (
    <span role="img" aria-label={`${rating} of 5 stars`} className="inline-flex text-amber-500">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} className={`h-4 w-4 ${n <= rating ? "fill-current" : "opacity-30"}`} aria-hidden />
      ))}
    </span>
  );
}
export const errText = (e: unknown, fallback: string): string => (e instanceof Error ? e.message : fallback);
