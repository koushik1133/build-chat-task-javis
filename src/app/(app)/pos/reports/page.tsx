import type { Metadata } from "next";
import { PosReports } from "@/components/pos/pos-reports";

export const metadata: Metadata = { title: "POS reports" };

export default function PosReportsPage() {
  return <PosReports />;
}
