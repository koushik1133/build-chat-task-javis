import type { visit } from "../source/visit";

export const visit_ar: Partial<Record<keyof typeof visit, string>> = {
  "public.booking.visit.heading": "أين يجب أن نأتي؟",
  "public.booking.visit.line1": "عنوان الشارع",
  "public.booking.visit.line2": "شقة أو مكتب أو طابق (اختياري)",
  "public.booking.visit.city": "المدينة أو البلدة",
  "public.booking.visit.state": "الولاية أو المنطقة (اختياري)",
  "public.booking.visit.postalCode": "الرمز البريدي",
  "public.booking.visit.country": "الدولة (اختياري)",
  "public.booking.visit.invalid": "يرجى إدخال عنوان الزيارة: عنوان الشارع ومدينة أو رمز بريدي.",
};
