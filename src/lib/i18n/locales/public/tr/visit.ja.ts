import type { visit } from "../source/visit";

export const visit_ja: Partial<Record<keyof typeof visit, string>> = {
  "public.booking.visit.heading": "どちらへお伺いしますか？",
  "public.booking.visit.line1": "番地・町名",
  "public.booking.visit.line2": "マンション名・部屋番号・階（任意）",
  "public.booking.visit.city": "市区町村",
  "public.booking.visit.state": "都道府県・地域（任意）",
  "public.booking.visit.postalCode": "郵便番号",
  "public.booking.visit.country": "国（任意）",
  "public.booking.visit.invalid": "訪問先の住所を入力してください。番地・町名と、市区町村または郵便番号が必要です。",
};
