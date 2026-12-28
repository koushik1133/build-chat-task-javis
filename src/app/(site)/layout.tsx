import { Manrope } from "next/font/google";
import { LandingNav } from "@/components/landing/nav";
import { SiteFooter } from "@/components/site/footer";
import "@/components/landing/landing.css";

const manrope = Manrope({ subsets: ["latin"], variable: "--font-landing", display: "swap" });

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`kh-landing ${manrope.variable} min-h-screen`}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-[color:var(--sheet)] focus:px-4 focus:py-2">Skip to content</a>
      <LandingNav />
      <main id="main">{children}</main>
      <SiteFooter />
    </div>
  );
}
