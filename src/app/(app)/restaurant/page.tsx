import type { Metadata } from "next";
import { RestaurantApp } from "@/components/restaurant/restaurant-app";

// Rendering mode: dynamic shell; a client component that talks to /api/restaurant/*.
export const metadata: Metadata = { title: "Restaurant" };

export default function RestaurantPage() {
  return <RestaurantApp />;
}
