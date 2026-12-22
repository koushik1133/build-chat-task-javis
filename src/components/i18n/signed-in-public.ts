import { en } from "@/lib/i18n/locales/public/en";
import type { Messages } from "@/lib/i18n";

/**
 * The few customer-facing strings signed-in screens show too (staff expense form, fundraising progress bars, billing
 * status chips and item tables). The browser's English fallback no longer carries the `public.*` catalog, so the app
 * layout sends these with its messages. Server only: importing this from a client component would put the whole
 * catalog back in the bundle.
 *
 * English, as these screens have always shown them. A screen that wants them translated passes its own set, as the
 * time clock and lesson player do. `__tests__/bundle-text.test.ts` fails when a signed-in screen uses a key that
 * nothing supplies.
 */
export const SIGNED_IN_PUBLIC_PREFIXES = [
  "public.expenses.",
  "public.give.raised",
  "public.give.percentOf",
  "public.doc.status.",
  "public.doc.items.",
  "public.doc.tax",
  "public.doc.subtotal",
  "public.doc.total",
] as const;

export const signedInPublicStrings: Messages = Object.fromEntries(
  Object.entries(en).filter(([key]) => SIGNED_IN_PUBLIC_PREFIXES.some((p) => key.startsWith(p)))
);
