import type { visit } from "../source/visit";

export const visit_id: Partial<Record<keyof typeof visit, string>> = {
  "public.booking.visit.heading": "Ke mana kami harus datang?",
  "public.booking.visit.line1": "Alamat jalan",
  "public.booking.visit.line2": "Apartemen, suite, atau lantai (opsional)",
  "public.booking.visit.city": "Kota",
  "public.booking.visit.state": "Provinsi atau wilayah (opsional)",
  "public.booking.visit.postalCode": "Kode pos",
  "public.booking.visit.country": "Negara (opsional)",
  "public.booking.visit.invalid": "Masukkan alamat kunjungan: alamat jalan dan kota atau kode pos.",
};
