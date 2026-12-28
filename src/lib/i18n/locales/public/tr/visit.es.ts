import type { visit } from "../source/visit";

export const visit_es: Partial<Record<keyof typeof visit, string>> = {
  "public.booking.visit.heading": "¿A dónde debemos ir?",
  "public.booking.visit.line1": "Dirección",
  "public.booking.visit.line2": "Apartamento, oficina o piso (opcional)",
  "public.booking.visit.city": "Ciudad o localidad",
  "public.booking.visit.state": "Provincia o región (opcional)",
  "public.booking.visit.postalCode": "Código postal",
  "public.booking.visit.country": "País (opcional)",
  "public.booking.visit.invalid": "Indique la dirección de la visita: calle y número, y una ciudad o un código postal.",
};
