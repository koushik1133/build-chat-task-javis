import type { Metadata } from "next";

export const siteUrl = () => (process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3001").replace(/\/$/, "");

export function pageMeta(title: string, description: string, path: string): Metadata {
  return { title: `${title} | KernelHub`, description, alternates: { canonical: `${siteUrl()}${path}` }, openGraph: { title, description, type: "website", url: `${siteUrl()}${path}` }, twitter: { card: "summary_large_image", title, description } };
}
