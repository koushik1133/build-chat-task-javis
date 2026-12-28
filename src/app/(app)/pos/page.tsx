import type { Metadata } from "next";
import { PosTerminal } from "@/components/pos/pos-terminal";

// Rendering mode: dynamic shell; the terminal is a client component that talks to /api/pos/*.
export const metadata: Metadata = { title: "Point of sale" };

export default function PosPage() {
  return <PosTerminal />;
}
