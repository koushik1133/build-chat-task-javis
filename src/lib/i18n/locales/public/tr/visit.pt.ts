import type { visit } from "../source/visit";

export const visit_pt: Partial<Record<keyof typeof visit, string>> = {
  "public.booking.visit.heading": "Onde devemos ir?",
  "public.booking.visit.line1": "Endereço",
  "public.booking.visit.line2": "Apartamento, sala ou andar (opcional)",
  "public.booking.visit.city": "Cidade",
  "public.booking.visit.state": "Estado ou região (opcional)",
  "public.booking.visit.postalCode": "CEP ou código postal",
  "public.booking.visit.country": "País (opcional)",
  "public.booking.visit.invalid": "Informe o endereço da visita: rua e número, e uma cidade ou um código postal.",
};
